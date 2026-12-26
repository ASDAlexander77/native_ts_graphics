// The sound's way out for the modules that make it (examples/golden_line/web_audio.ts, core/sound_synth.ts), over
// miniaudio: a playback device (WASAPI, PulseAudio/ALSA, AAudio, ...) that plays what is written to a queue ahead
// of it, miniaudio's ring buffer. The device's callback, on a thread of the system's, only copies from the queue.
// Donut_*AudioOutput* (core/interop/audio_output.d.ts; audio_output.ts wraps them as AudioOutput). Functions of no
// Donut object: nri_interop exports them too, for the NRI examples.

#ifndef NOMINMAX
#define NOMINMAX
#endif
#define MINIAUDIO_IMPLEMENTATION
#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_ENGINE
#define MA_NO_GENERATION
#include <miniaudio.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <memory>
#if defined(__ANDROID__) || defined(__linux__)
#include <sys/resource.h>
#endif

#include "donut_api.h"

struct AudioOutput
{
    // about 43 ms at 48 kHz: the callback's thread may be a slow core's, and what is queued covers a
    // stretch of sound that takes long to make
    static constexpr ma_uint32 AHEAD = 2048;

    ma_context context;
    ma_device device;
    ma_pcm_rb queue;
    bool contextOpen = false;
    bool deviceOpen = false;
    bool queueOpen = false;
    std::atomic<bool> suspended{ false };
    std::atomic<bool> playing{ false };         // something has been written
    std::atomic<long long> missed{ 0 };

    ~AudioOutput()
    {
        if (deviceOpen)
        {
            ma_device_uninit(&device);
        }
        if (contextOpen)
        {
            ma_context_uninit(&context);
        }
        if (queueOpen)
        {
            ma_pcm_rb_uninit(&queue);
        }
    }
};

static void playQueued(ma_device* device, void* output, const void*, ma_uint32 frameCount)
{
    AudioOutput* self = static_cast<AudioOutput*>(device->pUserData);
    float* out = static_cast<float*>(output);
    ma_uint32 done = 0;
    if (!self->suspended.load())
    {
        while (done < frameCount)       // (twice where the queue wraps round)
        {
            ma_uint32 count = frameCount - done;
            void* from = nullptr;
            if (ma_pcm_rb_acquire_read(&self->queue, &count, &from) != MA_SUCCESS || count == 0)
            {
                break;
            }
            std::memcpy(out + size_t(done) * 2, from, sizeof(float) * 2 * count);
            ma_pcm_rb_commit_read(&self->queue, count);
            done += count;
        }
        if (self->playing.load())
        {
            self->missed += frameCount - done;
        }
    }
    // suspended, or nothing queued: silence
    std::memset(out + size_t(done) * 2, 0, sizeof(float) * 2 * (frameCount - done));
}

extern "C"
{
    // Two channels at sampleRate on the default output (silent non-zero: on none, at the same pace); null
    // if none opens.
    DONUT_API AudioOutput* Donut_OpenAudioOutput(double sampleRate, int silent)
    {
        auto self = std::make_unique<AudioOutput>();
        if (ma_pcm_rb_init(ma_format_f32, 2, AudioOutput::AHEAD * 4, nullptr, nullptr, &self->queue) != MA_SUCCESS)
        {
            return nullptr;
        }
        self->queueOpen = true;
        const ma_backend none = ma_backend_null;
        if (silent)
        {
            if (ma_context_init(&none, 1, nullptr, &self->context) != MA_SUCCESS)
            {
                return nullptr;
            }
            self->contextOpen = true;
        }
        ma_device_config config = ma_device_config_init(ma_device_type_playback);
        config.playback.format = ma_format_f32;
        config.playback.channels = 2;
        config.sampleRate = ma_uint32(sampleRate);
        config.dataCallback = playQueued;
        config.pUserData = self.get();
        // Low latency first; if that device won't open or start, a conservative one. (On Android low
        // latency asks AAudio for an MMAP stream, whose start can fail as "disconnected" when the
        // endpoint is taken, as on a Galaxy S23; the conservative profile goes through the mixer.)
        for (ma_performance_profile profile : { ma_performance_profile_low_latency, ma_performance_profile_conservative })
        {
            config.performanceProfile = profile;
            if (ma_device_init(silent ? &self->context : nullptr, &config, &self->device) != MA_SUCCESS)
            {
                continue;
            }
            if (ma_device_start(&self->device) == MA_SUCCESS)
            {
                self->deviceOpen = true;
                return self.release();
            }
            ma_device_uninit(&self->device);
        }
        return nullptr;
    }

    // Stops it (nothing may write to it any more).
    DONUT_API void Donut_CloseAudioOutput(AudioOutput* audioOutput)
    {
        delete audioOutput;
    }

    // The frames to write now to keep it as far ahead as it should be; 0 while suspended.
    DONUT_API int Donut_GetAudioOutputSpace(AudioOutput* audioOutput)
    {
        if (audioOutput->suspended.load())
        {
            return 0;
        }
        return int(AudioOutput::AHEAD) - int(std::min(AudioOutput::AHEAD, ma_pcm_rb_available_read(&audioOutput->queue)));
    }

    // Queues frames, left and right in turn.
    DONUT_API void Donut_WriteAudioOutput(AudioOutput* audioOutput, const float* frames, int count)
    {
        ma_uint32 done = 0;
        while (done < ma_uint32(count))
        {
            ma_uint32 part = ma_uint32(count) - done;
            void* to = nullptr;
            if (ma_pcm_rb_acquire_write(&audioOutput->queue, &part, &to) != MA_SUCCESS || part == 0)
            {
                break;
            }
            std::memcpy(to, frames + size_t(done) * 2, sizeof(float) * 2 * part);
            ma_pcm_rb_commit_write(&audioOutput->queue, part);
            done += part;
        }
        audioOutput->playing.store(true);
    }

    // Plays silence (non-zero), what is queued kept, or goes on.
    DONUT_API void Donut_SuspendAudioOutput(AudioOutput* audioOutput, int suspended)
    {
        audioOutput->suspended.store(suspended != 0);
    }

    // Stops the device (non-zero: an app in the background, which should cost nothing), what is queued kept, or
    // starts it again: non-zero if it did.
    DONUT_API int Donut_StopAudioOutput(AudioOutput* audioOutput, int stopped)
    {
        return (stopped ? ma_device_stop(&audioOutput->device) : ma_device_start(&audioOutput->device)) == MA_SUCCESS ? 1 : 0;
    }

    // The frames played silent since the first was written because nothing was queued.
    DONUT_API double Donut_GetAudioOutputMissedFrames(AudioOutput* audioOutput)
    {
        return double(audioOutput->missed.load());
    }

    // The calling thread makes the sound: Android's and Linux's priority for it (ignored where not allowed).
    DONUT_API void Donut_RaiseAudioOutputThreadPriority(AudioOutput* audioOutput)
    {
        (void)audioOutput;
#if defined(__ANDROID__) || defined(__linux__)
        setpriority(PRIO_PROCESS, 0, -16);      // Android's THREAD_PRIORITY_AUDIO
#endif
    }
}
