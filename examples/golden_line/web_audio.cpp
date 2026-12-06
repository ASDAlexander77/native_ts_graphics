// A part of Web Audio, rendered as the specification and Chrome render it, for the Golden Line's
// soundtrack (examples/golden_line/golden_line_sound.ts, a port of a page written for Chrome): gains, biquad filters,
// stereo panners, delays (in a cycle too), a dynamics compressor, a wave shaper, a convolver, buffer
// sources, oscillators (with a periodic wave) and constant sources; their audio parameters, with
// automation events and audio-rate inputs; 128-frame quanta. Realtime (a miniaudio playback device:
// WASAPI, PulseAudio/ALSA, ...) or offline (rendered on the caller's thread, as an OfflineAudioContext,
// and written to a WAV file). The caller's calls are queued and taken at the start of the next quantum,
// as Web Audio's control thread hands them to its rendering thread. Matched node by node with Chrome's
// OfflineAudioContext, Chrome's own ways included: an event in force from frame ceil(time * rate), a
// k-rate target curve from its quantum's start, a source started between frames read from where it
// would be, a non-looping buffer read one frame past its end along the last two frames' slope, an
// oscillator started within a quantum reading the quantum's parameter values from the first, a cycle
// a quantum late at each trip (a node pulled while it renders hands out its last output) and the
// compressor's kernel (its detector starting at 0).
// Donut_*WebAudio* (core/interop/web_audio.d.ts; examples/golden_line/web_audio.ts wraps them as WebAudio).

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
#include <chrono>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#if defined(__ANDROID__) || defined(__linux__)
#include <sys/resource.h>
#include <unistd.h>
#endif

#include "../../core/donut_api.h"

namespace webaudio
{
    constexpr int QUANTUM = 128;
    constexpr double PI = 3.14159265358979323846;

    // Donut_CreateWebAudioNode's kinds (core/interop/web_audio.d.ts)
    enum Kind
    {
        KIND_DESTINATION,
        KIND_GAIN,
        KIND_BIQUAD,
        KIND_PANNER,
        KIND_DELAY,
        KIND_COMPRESSOR,
        KIND_WAVESHAPER,
        KIND_CONVOLVER,
        KIND_BUFFER_SOURCE,
        KIND_OSCILLATOR,
        KIND_CONSTANT
    };

    enum BiquadType
    {
        BIQUAD_LOWPASS,
        BIQUAD_HIGHPASS,
        BIQUAD_BANDPASS
    };

    // Donut_SetWebAudioParam's operations
    enum ParamOp
    {
        OP_VALUE,           // the value setter
        OP_SET_AT,          // setValueAtTime
        OP_LINEAR,          // linearRampToValueAtTime
        OP_TARGET,          // setTargetAtTime
        OP_CANCEL           // cancelScheduledValues
    };

    enum EventType
    {
        EVENT_SET,
        EVENT_LINEAR,
        EVENT_TARGET
    };

    struct Bus
    {
        int channels = 1;
        float data[2][QUANTUM];

        void silence(int count)
        {
            channels = count;
            std::memset(data, 0, sizeof(data));
        }
    };

    // An AudioBuffer: immutable once a node holds it.
    struct Buffer
    {
        int channels = 1;
        int length = 0;
        double rate = 48000.0;
        std::vector<float> data[2];
    };

    struct Event
    {
        EventType type;
        double time;
        double value;
        double tau;
        double frame;   // the first frame it is in force at: ceil(time * sampleRate), as Chrome counts
        double origin;  // where a target's curve starts (a k-rate parameter's: its quantum's start, as Chrome)
    };

    // An AudioParam: its value (the intrinsic value before any event), its automation events and the
    // nodes connected to it, summed in (down-mixed to mono).
    struct Param
    {
        double value = 0.0;
        bool kRate = false;
        double minValue = -3.4028235e38;
        double maxValue = 3.4028235e38;
        std::vector<Event> events;
        // events[0] is the event in force (once `started`), and `startValue` the value at its time
        bool started = false;
        double startValue = 0.0;
        // the value last computed (Chrome's a-rate target curve steps on from it, and stands still while
        // the parameter's node isn't rendered), and the time of the quantum being computed
        double last = 0.0;
        double lastFrame = -2.0;
        double targetStart = -1.0;      // where the a-rate target in force started (-1: not rendered yet)
        bool converged = false;
        double quantumTime = 0.0;
        double sampleRate = 48000.0;
        std::vector<int> inputs;
        float values[QUANTUM];
        // the a-rate target's step for the last tau seen (an exp a frame otherwise)
        double stepTau = -1.0;
        double stepK = 0.0;

        void insert(Event e, double sampleRate)
        {
            e.frame = std::ceil(e.time * sampleRate);
            e.origin = kRate ? std::floor(e.frame / QUANTUM) * QUANTUM / sampleRate : e.time;
            auto at = events.begin();
            if (started && !events.empty())
            {
                ++at;   // the event in force stays first
            }
            while (at != events.end() && at->time <= e.time)
            {
                if (at->time == e.time && at->type == e.type)
                {
                    *at = e;    // one event of a type at a time: the later call replaces it
                    return;
                }
                ++at;
            }
            events.insert(at, e);
        }

        // Chrome's "sample-accurate values" for the quantum from frame q: anything connected, or automation
        // that reaches into it (not a value set before and simply standing)
        bool perSample(double q) const
        {
            if (!inputs.empty())
            {
                return true;
            }
            if (events.empty())
            {
                return false;
            }
            if (started)
            {
                return events.size() > 1 || events[0].type != EVENT_SET;
            }
            return events[0].frame < q + QUANTUM;
        }

        void cancel(double time)
        {
            // every event at or after `time` goes (a ramp that would end after it too)
            size_t keep = 0;
            while (keep < events.size() && events[keep].time < time)
            {
                keep++;
            }
            events.resize(keep);
            if (events.empty())
            {
                started = false;
            }
        }

        // the value the event in force gives at time t
        double curve(double t) const
        {
            const Event& e = events[0];
            if (e.type == EVENT_TARGET)
            {
                return e.value + (startValue - e.value) * std::exp(-(t - e.origin) / e.tau);
            }
            return e.value;
        }

        // the automation's value at frame f, time t (increasing from call to call)
        double at(double f, double t)
        {
            bool came = false;      // an event came into force in this call
            bool afterTarget = false;
            double oldTarget = 0.0, oldTau = 1.0;
            while (!events.empty())
            {
                size_t next = started ? 1 : 0;
                if (next >= events.size() || events[next].frame > f)
                {
                    break;
                }
                came = true;
                afterTarget = started && events[0].type == EVENT_TARGET;
                if (afterTarget)
                {
                    oldTarget = events[0].value;
                    oldTau = events[0].tau;
                }
                // events[next] comes into force: the value just before it starts it off
                double before;
                if (!kRate && events[next].type == EVENT_TARGET && (!started || events[0].type == EVENT_TARGET))
                {
                    // (Chrome's a-rate target after another, or after none, starts from the value last computed,
                    // the one before taking a last step if this one starts right on the frame; after a value set
                    // or a ramp, from that)
                    before = double(last);
                    if (started && events[next].time * sampleRate == events[next].frame)
                    {
                        double oldK = float(1.0 - std::exp(-1.0 / (sampleRate * events[0].tau)));
                        before = last + (events[0].value - last) * oldK;
                    }
                }
                else if (!started)
                {
                    before = value;
                }
                else if (events[next].type == EVENT_LINEAR)
                {
                    before = events[next].value;
                }
                else
                {
                    before = curve(events[next].time);
                }
                if (started)
                {
                    events.erase(events.begin());
                }
                started = true;
                startValue = events[0].type == EVENT_TARGET ? before : events[0].value;
                targetStart = -1.0;
            }
            if (events.empty())
            {
                return value;
            }
            size_t next = started ? 1 : 0;
            if (next < events.size() && events[next].type == EVENT_LINEAR)
            {
                // a ramp from the event in force (or from now, with none) to the next event
                const Event& r = events[next];
                double t0 = started ? events[0].time : t;
                double v0 = started ? (events[0].type == EVENT_TARGET ? startValue : events[0].value) : value;
                if (r.time <= t0)
                {
                    return r.value;
                }
                return v0 + (r.value - v0) * (t - t0) / (r.time - t0);
            }
            if (!started)
            {
                return value;
            }
            const Event& e = events[0];
            if (e.type != EVENT_TARGET)
            {
                return curve(t);
            }
            if (kRate)
            {
                // k-rate: Chrome's recursion in floats, a step a quantum. The quantum a target comes into force
                // in, the one before it (if a target) takes its step first; then, if the target starts within a
                // frame before this quantum, the curve itself, otherwise its first step.
                float target = float(e.value);
                float k = float(1.0 - std::exp(-double(QUANTUM) / (sampleRate * e.tau)));
                float prev = float(last);
                float v;
                if (came)
                {
                    float base = prev;
                    double fr = e.time * sampleRate;
                    // (the target before is stale, and skipped, unless this one starts right on the frame)
                    if (afterTarget && fr == f)
                    {
                        float oldK = float(1.0 - std::exp(-double(QUANTUM) / (sampleRate * oldTau)));
                        base = prev + (float(oldTarget) - prev) * oldK;
                    }
                    else if (!afterTarget)
                    {
                        base = float(startValue);
                    }
                    if (fr <= f && f < fr + 1.0)
                    {
                        v = float(e.value + (double(base) - e.value) * std::exp(-(f / sampleRate - e.time) / e.tau));
                    }
                    else
                    {
                        v = base + (target - base) * k;
                    }
                }
                else
                {
                    bool done = t > e.time + 10.0 * e.tau
                        || (target == 0.0f ? std::fabs(prev) < 1e-20f : std::fabs(target - prev) < 1.5e-6f * std::fabs(prev));
                    v = done ? target : prev + (target - prev) * k;
                }
                return v;
            }
            // a-rate: Chrome's recursion (the value kept in double, handed out in floats), stepping on from the value last computed. Rendered from its
            // first frame, the curve starts there (between frames, from the curve itself); first rendered later
            // (its node unheard till then), it starts where it is first rendered, from the value it stood at.
            // After quanta it isn't rendered in, it picks up again at the value it stopped at. Converged (ten
            // time constants from where it started, or within 1.5e-6 of the target) at a quantum's start: the
            // target.
            double target = float(e.value);
            double v;
            bool begins = targetStart < 0.0;
            if (begins && f == e.frame)
            {
                targetStart = e.time;
                v = e.value + (startValue - e.value) * std::exp(-(f / sampleRate - e.time) / e.tau);
            }
            else
            {
                if (begins)
                {
                    targetStart = std::round(quantumTime * sampleRate) / sampleRate;
                }
                if (f == std::round(quantumTime * sampleRate))
                {
                    converged = quantumTime > targetStart + 10.0 * e.tau
                        || (target == 0.0 ? std::fabs(last) < 1e-20 : std::fabs(target - last) < 1.5e-6 * std::fabs(last));
                }
                if (e.tau != stepTau)
                {
                    stepTau = e.tau;
                    stepK = float(1.0 - std::exp(-1.0 / (sampleRate * e.tau)));
                }
                double k = stepK;
                v = converged ? target : begins || f != lastFrame + 1.0 ? last : last + (target - last) * k;
            }
            return v;
        }
    };

    struct Context;

    // a * b, written out: what std::complex's operator* gives for finite values, without the call into the
    // runtime (__mulsc3, for the NaN and infinity cases) clang makes of it unless fast math is on
    inline std::complex<float> mul(std::complex<float> a, std::complex<float> b)
    {
        return { a.real() * b.real() - a.imag() * b.imag(), a.real() * b.imag() + a.imag() * b.real() };
    }

    // The convolver's engine: uniformly partitioned convolution in two stages, the head in quantum-sized
    // blocks (no latency) and the tail in larger ones, each block's spectrum multiplied by the response's.
    class Fft
    {
    public:
        explicit Fft(int size) : n(size)
        {
            twiddles.resize(n / 2);
            for (int i = 0; i < n / 2; i++)
            {
                twiddles[i] = std::polar(1.0f, float(-2.0 * PI * i / n));
            }
            bits = 0;
            while ((1 << bits) < n)
            {
                bits++;
            }
            reversed.resize(n);
            for (int i = 0; i < n; i++)
            {
                int r = 0;
                for (int b = 0; b < bits; b++)
                {
                    r |= ((i >> b) & 1) << (bits - 1 - b);
                }
                reversed[i] = r;
            }
        }

        // in place; inverse leaves the result n times too large
        void transform(std::complex<float>* x, bool inverse) const
        {
            for (int i = 0; i < n; i++)
            {
                if (i < reversed[i])
                {
                    std::swap(x[i], x[reversed[i]]);
                }
            }
            for (int len = 2; len <= n; len <<= 1)
            {
                int step = n / len;
                for (int i = 0; i < n; i += len)
                {
                    for (int j = 0; j < len / 2; j++)
                    {
                        std::complex<float> w = twiddles[j * step];
                        if (inverse)
                        {
                            w = std::conj(w);
                        }
                        std::complex<float> u = x[i + j];
                        std::complex<float> v = mul(x[i + j + len / 2], w);
                        x[i + j] = u + v;
                        x[i + j + len / 2] = u - v;
                    }
                }
            }
        }

        int n;

    private:
        int bits;
        std::vector<std::complex<float>> twiddles;
        std::vector<int> reversed;
    };

    // One stage: response taps [offset, offset + partitions * block), in blocks of `block` (offset is 0
    // or a multiple of block no smaller than it, so a finished input block's result is due at once).
    struct ConvolverStage
    {
        int block = 0;
        int offset = 0;
        int partitions = 0;
        std::unique_ptr<Fft> fft;
        std::vector<std::complex<float>> response;     // partitions x (block + 1) bins
        std::vector<std::complex<float>> history;      // the input spectra, newest at `head`
        int head = 0;
        std::vector<float> input;                      // the last 2 * block input samples
        int filled = 0;                                // samples of the current block taken in
        std::vector<float> output;                     // the result for the block being played
        std::vector<std::complex<float>> scratch;
        // the tail: the older blocks' part of the next result, summed a share at a time while a block fills
        std::vector<std::complex<float>> older;
        int olderDone = 1;                             // partitions summed into `older` so far (from 1)

        void init(const float* taps, int length, int blockSize, int from, int to)
        {
            block = blockSize;
            offset = from;
            partitions = (to - from + block - 1) / block;
            fft = std::make_unique<Fft>(2 * block);
            int bins = block + 1;
            response.assign(size_t(partitions) * bins, {});
            scratch.resize(2 * block);
            for (int p = 0; p < partitions; p++)
            {
                std::fill(scratch.begin(), scratch.end(), std::complex<float>());
                for (int i = 0; i < block; i++)
                {
                    int k = from + p * block + i;
                    if (k < to && k < length)
                    {
                        scratch[i] = taps[k];
                    }
                }
                fft->transform(scratch.data(), false);
                std::copy(scratch.begin(), scratch.begin() + bins, response.begin() + size_t(p) * bins);
            }
            history.assign(size_t(partitions) * bins, {});
            head = 0;
            input.assign(2 * block, 0.0f);
            filled = 0;
            output.assign(block, 0.0f);
            older.assign(bins, {});
            olderDone = 1;
        }

        // partitions [olderDone, upTo) of the older blocks into `older` (partition p meets the block p back from
        // the one being filled: history[(head + p - 1) % partitions], head the newest finished block)
        void sumOlder(int upTo)
        {
            int bins = block + 1;
            for (; olderDone < upTo; olderDone++)
            {
                const std::complex<float>* h = response.data() + size_t(olderDone) * bins;
                const std::complex<float>* x = history.data() + size_t((head + olderDone - 1) % partitions) * bins;
                for (int k = 0; k < bins; k++)
                {
                    older[k] += mul(h[k], x[k]);
                }
            }
        }

        void runBlock()
        {
            int bins = block + 1;
            for (int i = 0; i < 2 * block; i++)
            {
                scratch[i] = input[i];
            }
            fft->transform(scratch.data(), false);
            if (offset != 0)
            {
                // the tail: the older blocks' share is summed already (what is left of it, now); this block's last
                sumOlder(partitions);
                head = (head + partitions - 1) % partitions;
                std::copy(scratch.begin(), scratch.begin() + bins, history.begin() + size_t(head) * bins);
                const std::complex<float>* h = response.data();
                for (int k = 0; k < bins; k++)
                {
                    scratch[k] = older[k] + mul(h[k], scratch[k]);
                }
                std::fill(scratch.begin() + bins, scratch.end(), std::complex<float>());
                std::fill(older.begin(), older.end(), std::complex<float>());
                olderDone = 1;
            }
            else
            {
                head = (head + partitions - 1) % partitions;
                std::copy(scratch.begin(), scratch.begin() + bins, history.begin() + size_t(head) * bins);
                std::fill(scratch.begin(), scratch.end(), std::complex<float>());
                for (int p = 0; p < partitions; p++)
                {
                    const std::complex<float>* h = response.data() + size_t(p) * bins;
                    const std::complex<float>* x = history.data() + size_t((head + p) % partitions) * bins;
                    for (int k = 0; k < bins; k++)
                    {
                        scratch[k] += mul(h[k], x[k]);
                    }
                }
            }
            for (int k = 1; k < block; k++)
            {
                scratch[2 * block - k] = std::conj(scratch[k]);
            }
            fft->transform(scratch.data(), true);
            float scale = 1.0f / float(2 * block);
            for (int i = 0; i < block; i++)
            {
                output[i] = scratch[block + i].real() * scale;
            }
        }

        // takes `count` input samples (count divides block) and adds this stage's output for them
        void process(const float* in, float* out, int count)
        {
            if (offset == 0)
            {
                // the head: the block is the quantum itself, its result due now
                std::memmove(input.data(), input.data() + block, sizeof(float) * block);
                std::memcpy(input.data() + block, in, sizeof(float) * block);
                runBlock();
                for (int i = 0; i < count; i++)
                {
                    out[i] += output[i];
                }
                return;
            }
            for (int i = 0; i < count; i++)
            {
                out[i] += output[filled + i];
            }
            std::memcpy(input.data() + block + filled, in, sizeof(float) * count);
            filled += count;
            // a share of the older blocks' sum each call, so that the block's end has only its own to do
            int calls = block / count;
            sumOlder(1 + int((long long)(partitions - 1) * (filled / count) / calls));
            if (filled == block)
            {
                runBlock();
                std::memmove(input.data(), input.data() + block, sizeof(float) * block);
                filled = 0;
            }
        }
    };

    struct ConvolverChannel
    {
        static constexpr int HEAD = 2048;
        static constexpr int TAIL_BLOCK = 2048;
        std::vector<ConvolverStage> stages;
        // Silent input for longer than the response (and the blocks in flight): every buffer and spectrum is
        // zero, so is the output, and only the tail's place in its block is kept (as Chrome stops rendering a
        // convolver whose input has been silent for its tail time).
        long long silentFor = 0;
        long long silentEnough = 0;

        void init(const float* taps, int length)
        {
            silentFor = 0;
            silentEnough = (long long)length + 4LL * TAIL_BLOCK + 4LL * QUANTUM;
            stages.clear();
            stages.emplace_back();
            stages.back().init(taps, length, QUANTUM, 0, std::min(length, HEAD));
            if (length > HEAD)
            {
                stages.emplace_back();
                stages.back().init(taps, length, TAIL_BLOCK, HEAD, length);
            }
        }

        void process(const float* in, float* out)
        {
            std::memset(out, 0, sizeof(float) * QUANTUM);
            bool silent = true;
            for (int i = 0; i < QUANTUM && silent; i++)
            {
                silent = in[i] == 0.0f;
            }
            silentFor = silent ? silentFor + QUANTUM : 0;
            if (silentFor > silentEnough)
            {
                for (ConvolverStage& s : stages)
                {
                    if (s.offset != 0)
                    {
                        s.filled += QUANTUM;
                        if (s.filled == s.block)
                        {
                            s.filled = 0;
                            s.olderDone = 1;
                        }
                    }
                }
                return;
            }
            for (ConvolverStage& s : stages)
            {
                s.process(in, out, QUANTUM);
            }
        }
    };

    struct Node
    {
        Kind kind = KIND_GAIN;
        int id = 0;
        std::vector<int> inputs;
        Param params[5];
        int paramCount = 0;
        uint64_t renderedQuantum = ~0ull;
        Bus out;
        Bus in;

        // biquad
        int biquadType = BIQUAD_LOWPASS;
        double x1[2] = {}, x2[2] = {}, y1[2] = {}, y2[2] = {};

        // delay
        std::vector<float> ring[2];
        int writeIndex = 0;

        // compressor (Chrome's DynamicsCompressorKernel, as measured)
        struct Compressor
        {
            double threshold = 1e9, knee = 1e9, ratio = 1e9;
            double linearThreshold = 0, kneeThresholdDb = 0, kneeThreshold = 0, ykneeThresholdDb = 0, slope = 1, k = 1;
            std::vector<float> delay[2];
            int writeIndex = 0;
            double detectorAverage = 0.0;   // as Chrome resets it: the start fades in
            double compressorGain = 1.0;
            double maxAttackCompressionDiffDb = -1.0;
        } comp;

        // wave shaper
        std::vector<float> curve;

        // convolver
        std::shared_ptr<const Buffer> impulse;
        ConvolverChannel conv[2];

        // sources
        std::shared_ptr<const Buffer> buffer;
        bool loop = false;
        bool started = false;
        bool ended = false;
        bool endHandled = false;
        double startTime = 0.0;
        double offset = 0.0;
        double stopTime = 1e300;
        double readIndex = 0.0;
        bool playing = false;
        std::vector<int> freeOnEnd;

        // oscillator
        bool periodic = false;
        std::vector<float> harmonics;   // sine terms, harmonics[k] for the k-th
        double normalization = 1.0;
        double phase = 0.0;             // in cycles
    };

    struct Command
    {
        enum Type
        {
            CREATE,
            CONNECT,
            DISCONNECT,
            FREE,
            FREE_ON_END,
            PARAM,
            SET_BUFFER,
            SET_LOOP,
            SET_CURVE,
            SET_WAVE,
            SET_TYPE,
            START,
            STOP
        } type;
        int node = 0;
        int other = 0;
        int index = 0;
        int op = 0;
        double a = 0.0, b = 0.0, c = 0.0;
        std::shared_ptr<const Buffer> buffer;
        std::shared_ptr<std::vector<float>> data;
        // a convolver's response, partitioned and transformed on the caller's thread (the renderer swaps it in)
        std::shared_ptr<std::vector<ConvolverChannel>> channels;
    };

    double linearToDb(double x)
    {
        return x > 0 ? 20.0 * std::log10(x) : -1000.0;
    }

    double dbToLinear(double x)
    {
        return std::pow(10.0, 0.05 * x);
    }

    struct Context
    {
        double sampleRate = 48000.0;
        uint64_t frame = 0;                         // frames rendered
        std::atomic<double> time{ 0.0 };            // currentTime, for the caller
        std::unordered_map<int, std::unique_ptr<Node>> nodes;
        std::vector<Node*> delays;
        std::vector<Node*> sources;
        std::mutex mutex;
        std::vector<Command> pending;
        std::vector<Command> taking;
        int nextNode = 1;
        int nextBuffer = 1;
        std::unordered_set<int> callerConvolvers;                    // the caller's: the convolver nodes
        std::unordered_map<int, std::shared_ptr<Buffer>> buffers;     // the caller's

        // realtime
        bool realtime = false;
        ma_device device;
        bool deviceOpen = false;
        std::atomic<bool> suspended{ false };
        // Rendered ahead on a thread of its own into a ring the device's callback copies from (as Chrome renders
        // ahead of the output): the callback's thread may be a slow core's, and a quantum that takes long is
        // covered by what is queued. (RING_AHEAD frames: about 43 ms at 48 kHz.)
        static constexpr int RING_FRAMES = 8192;
        static constexpr int RING_AHEAD = 2048;
        std::vector<float> ring;
        std::atomic<uint64_t> ringWritten{ 0 };
        std::atomic<uint64_t> ringRead{ 0 };
        std::thread renderer;
        std::atomic<bool> stopping{ false };
        Bus played;

        // offline: what reached the destination
        std::vector<float> recording;
        bool recordingOn = false;

        Node* node(int id)
        {
            auto it = nodes.find(id);
            return it == nodes.end() ? nullptr : it->second.get();
        }

        double now() const
        {
            return double(frame) / sampleRate;
        }

        void initParams(Node& n)
        {
            auto set = [&](int i, double value, double lo, double hi)
            {
                n.params[i].value = value;
                n.params[i].last = value;
                n.params[i].sampleRate = sampleRate;
                n.params[i].minValue = lo;
                n.params[i].maxValue = hi;
            };
            double nyquist = sampleRate / 2;
            switch (n.kind)
            {
            case KIND_GAIN:
                n.paramCount = 1;
                set(0, 1.0, -3.4028235e38, 3.4028235e38);
                break;
            case KIND_BIQUAD:
                n.paramCount = 3;
                set(0, 350.0, 0.0, nyquist);
                set(1, 1.0, -3.4028235e38, 3.4028235e38);
                set(2, 0.0, -153600.0, 153600.0);
                break;
            case KIND_PANNER:
                n.paramCount = 1;
                set(0, 0.0, -1.0, 1.0);
                break;
            case KIND_DELAY:
                n.paramCount = 1;
                set(0, 0.0, 0.0, 180.0);
                break;
            case KIND_COMPRESSOR:
                n.paramCount = 5;
                set(0, -24.0, -100.0, 0.0);
                set(1, 30.0, 0.0, 40.0);
                set(2, 12.0, 1.0, 20.0);
                set(3, 0.003, 0.0, 1.0);
                set(4, 0.25, 0.0, 1.0);
                break;
            case KIND_BUFFER_SOURCE:
                n.paramCount = 2;
                set(0, 1.0, -3.4028235e38, 3.4028235e38);
                set(1, 0.0, -3.4028235e38, 3.4028235e38);
                n.params[0].kRate = true;
                n.params[1].kRate = true;
                break;
            case KIND_OSCILLATOR:
                n.paramCount = 2;
                set(0, 440.0, -nyquist, nyquist);
                set(1, 0.0, -153600.0, 153600.0);
                break;
            case KIND_CONSTANT:
                n.paramCount = 1;
                set(0, 1.0, -3.4028235e38, 3.4028235e38);
                break;
            default:
                n.paramCount = 0;
                break;
            }
        }

        void create(int id, int kind, double a)
        {
            auto n = std::make_unique<Node>();
            n->kind = Kind(kind);
            n->id = id;
            initParams(*n);
            if (kind == KIND_BIQUAD)
            {
                n->biquadType = int(a);
            }
            else if (kind == KIND_DELAY)
            {
                int length = int(std::ceil(std::max(a, 0.01) * sampleRate)) + QUANTUM + 2;
                n->ring[0].assign(length, 0.0f);
                n->ring[1].assign(length, 0.0f);
                delays.push_back(n.get());
            }
            else if (kind == KIND_COMPRESSOR)
            {
                n->comp.delay[0].assign(1024, 0.0f);
                n->comp.delay[1].assign(1024, 0.0f);
            }
            else if (kind == KIND_BUFFER_SOURCE || kind == KIND_OSCILLATOR || kind == KIND_CONSTANT)
            {
                sources.push_back(n.get());
            }
            nodes[id] = std::move(n);
        }

        void unlink(int id)
        {
            for (auto& [key, n] : nodes)
            {
                auto& in = n->inputs;
                in.erase(std::remove(in.begin(), in.end(), id), in.end());
                for (int p = 0; p < n->paramCount; p++)
                {
                    auto& pin = n->params[p].inputs;
                    pin.erase(std::remove(pin.begin(), pin.end(), id), pin.end());
                }
            }
        }

        void free(int id)
        {
            Node* n = node(id);
            if (!n)
            {
                return;
            }
            unlink(id);
            delays.erase(std::remove(delays.begin(), delays.end(), n), delays.end());
            sources.erase(std::remove(sources.begin(), sources.end(), n), sources.end());
            nodes.erase(id);
        }

        void apply(Command& c)
        {
            switch (c.type)
            {
            case Command::CREATE:
                create(c.node, c.op, c.a);
                break;
            case Command::CONNECT:
            {
                Node* to = node(c.other);
                if (!to || !node(c.node))
                {
                    break;
                }
                auto& list = c.index < 0 ? to->inputs : to->params[c.index].inputs;
                if (std::find(list.begin(), list.end(), c.node) == list.end())
                {
                    list.push_back(c.node);
                }
                break;
            }
            case Command::DISCONNECT:
                if (c.other < 0)
                {
                    unlink(c.node);
                }
                else if (Node* to = node(c.other))
                {
                    auto& list = c.index < 0 ? to->inputs : to->params[c.index].inputs;
                    list.erase(std::remove(list.begin(), list.end(), c.node), list.end());
                }
                break;
            case Command::FREE:
                free(c.node);
                break;
            case Command::FREE_ON_END:
                if (Node* n = node(c.node))
                {
                    n->freeOnEnd.push_back(c.other);
                }
                break;
            case Command::PARAM:
            {
                Node* n = node(c.node);
                if (!n || c.index >= n->paramCount)
                {
                    break;
                }
                Param& p = n->params[c.index];
                // (as the spec has it: a time before currentTime is currentTime)
                if (c.op == OP_SET_AT || c.op == OP_LINEAR || c.op == OP_TARGET)
                {
                    c.b = std::max(c.b, now());
                }
                switch (c.op)
                {
                case OP_VALUE:
                    if (p.events.empty())
                    {
                        p.value = c.a;
                        p.last = c.a;
                    }
                    else
                    {
                        p.insert({ EVENT_SET, c.b, c.a, 0.0, 0.0 }, sampleRate);
                    }
                    break;
                case OP_SET_AT:
                    p.insert({ EVENT_SET, c.b, c.a, 0.0, 0.0 }, sampleRate);
                    break;
                case OP_LINEAR:
                    p.insert({ EVENT_LINEAR, c.b, c.a, 0.0, 0.0 }, sampleRate);
                    break;
                case OP_TARGET:
                    p.insert({ EVENT_TARGET, c.b, c.a, std::max(c.c, 1e-9), 0.0 }, sampleRate);
                    break;
                case OP_CANCEL:
                    p.cancel(c.b);
                    break;
                }
                break;
            }
            case Command::SET_BUFFER:
                if (Node* n = node(c.node))
                {
                    if (n->kind == KIND_CONVOLVER)
                    {
                        n->impulse = c.buffer;
                        for (int ch = 0; ch < 2; ch++)
                        {
                            if (c.channels)
                            {
                                std::swap(n->conv[ch], (*c.channels)[ch]);
                            }
                            else
                            {
                                const Buffer& b = *c.buffer;
                                const std::vector<float>& taps = b.data[std::min(ch, b.channels - 1)];
                                n->conv[ch].init(taps.data(), b.length);
                            }
                        }
                    }
                    else
                    {
                        n->buffer = c.buffer;
                    }
                }
                break;
            case Command::SET_LOOP:
                if (Node* n = node(c.node))
                {
                    n->loop = c.op != 0;
                }
                break;
            case Command::SET_CURVE:
                if (Node* n = node(c.node))
                {
                    n->curve = *c.data;
                }
                break;
            case Command::SET_WAVE:
                if (Node* n = node(c.node))
                {
                    setWave(*n, *c.data);
                }
                break;
            case Command::SET_TYPE:
                if (Node* n = node(c.node))
                {
                    n->biquadType = c.op;
                }
                break;
            case Command::START:
                if (Node* n = node(c.node))
                {
                    n->started = true;
                    n->startTime = c.a;
                    n->offset = c.b;
                }
                break;
            case Command::STOP:
                if (Node* n = node(c.node))
                {
                    n->stopTime = c.a;
                }
                break;
            }
        }

        // A periodic wave of sine terms, normalized as Chrome does: its peak over a period is 1.
        void setWave(Node& n, const std::vector<float>& imag)
        {
            n.periodic = true;
            n.harmonics = imag;
            constexpr int SIZE = 4096;
            double peak = 0.0;
            for (int i = 0; i < SIZE; i++)
            {
                double s = 0.0;
                for (size_t k = 1; k < imag.size(); k++)
                {
                    s += imag[k] * std::sin(2.0 * PI * double(k) * i / SIZE);
                }
                peak = std::max(peak, std::fabs(s));
            }
            n.normalization = peak > 0 ? 1.0 / peak : 1.0;
        }

        // ---- rendering

        void mixInto(Bus& dst, const Bus& src)
        {
            if (dst.channels == src.channels)
            {
                for (int c = 0; c < dst.channels; c++)
                {
                    for (int i = 0; i < QUANTUM; i++)
                    {
                        dst.data[c][i] += src.data[c][i];
                    }
                }
            }
            else if (dst.channels == 2)
            {
                // mono up-mixed: the same to both
                for (int i = 0; i < QUANTUM; i++)
                {
                    dst.data[0][i] += src.data[0][i];
                    dst.data[1][i] += src.data[0][i];
                }
            }
            else
            {
                // stereo down-mixed: the average
                for (int i = 0; i < QUANTUM; i++)
                {
                    dst.data[0][i] += 0.5f * (src.data[0][i] + src.data[1][i]);
                }
            }
        }

        // the node's input: its inputs' outputs summed at the channel count they call for
        void gather(Node& n, int maxChannels, int fixedChannels)
        {
            int channels = 1;
            std::vector<Bus*> outs;
            outs.reserve(n.inputs.size());
            for (int id : n.inputs)
            {
                if (Node* src = node(id))
                {
                    Bus* b = pull(*src);
                    outs.push_back(b);
                    channels = std::max(channels, b->channels);
                }
            }
            if (fixedChannels > 0)
            {
                channels = fixedChannels;
            }
            channels = std::min(channels, maxChannels);
            n.in.silence(channels);
            for (Bus* b : outs)
            {
                mixInto(n.in, *b);
            }
        }

        // a parameter's values over the quantum (true if they change within it)
        bool paramValues(Node& n, int index)
        {
            Param& p = n.params[index];
            double t0 = now();
            bool automated = !p.events.empty();
            if (automated)
            {
                p.quantumTime = t0;
                p.converged = false;
                // (a k-rate parameter: one value for the quantum, at its start)
                for (int i = 0; i < (p.kRate ? 1 : QUANTUM); i++)
                {
                    double v = p.at(double(frame + i), t0 + double(i) / sampleRate);
                    p.values[i] = float(v);
                    p.last = v;
                    p.lastFrame = double(frame + i);
                }
                if (p.kRate)
                {
                    std::fill(p.values + 1, p.values + QUANTUM, p.values[0]);
                }
            }
            else
            {
                std::fill(p.values, p.values + QUANTUM, float(p.value));
            }
            bool varying = automated;
            if (!p.inputs.empty())
            {
                Bus sum;
                sum.silence(1);
                for (int id : p.inputs)
                {
                    if (Node* src = node(id))
                    {
                        mixInto(sum, *pull(*src));
                    }
                }
                for (int i = 0; i < QUANTUM; i++)
                {
                    p.values[i] += sum.data[0][i];
                }
                varying = true;
            }
            float lo = float(p.minValue), hi = float(p.maxValue);
            for (int i = 0; i < QUANTUM; i++)
            {
                p.values[i] = std::min(hi, std::max(lo, p.values[i]));
            }
            return varying;
        }

        // A node is rendered once a quantum. Pulled again while it renders (a cycle), it hands out what it
        // has: its previous quantum's output, as Chrome's does, so each trip round a cycle is a quantum late.
        // (Every node gathers its inputs before writing its output.)
        Bus* pull(Node& n)
        {
            if (n.renderedQuantum != frame)
            {
                n.renderedQuantum = frame;
                process(n);
            }
            return &n.out;
        }

        void process(Node& n)
        {
            switch (n.kind)
            {
            case KIND_DESTINATION:
                gather(n, 2, 2);
                n.out = n.in;
                break;
            case KIND_GAIN:
            {
                gather(n, 2, 0);
                paramValues(n, 0);
                n.out.channels = n.in.channels;
                for (int c = 0; c < n.in.channels; c++)
                {
                    for (int i = 0; i < QUANTUM; i++)
                    {
                        n.out.data[c][i] = n.in.data[c][i] * n.params[0].values[i];
                    }
                }
                break;
            }
            case KIND_BIQUAD:
                gather(n, 2, 0);
                processBiquad(n);
                break;
            case KIND_PANNER:
                gather(n, 2, 0);
                processPanner(n);
                break;
            case KIND_DELAY:
                gather(n, 2, 0);
                processDelay(n);
                break;
            case KIND_COMPRESSOR:
                gather(n, 2, 0);
                processCompressor(n);
                break;
            case KIND_WAVESHAPER:
                gather(n, 2, 0);
                processShaper(n);
                break;
            case KIND_CONVOLVER:
                gather(n, 2, 0);
                processConvolver(n);
                break;
            case KIND_BUFFER_SOURCE:
                processBufferSource(n);
                break;
            case KIND_OSCILLATOR:
                processOscillator(n);
                break;
            case KIND_CONSTANT:
                processConstant(n);
                break;
            }
        }

        void processBiquad(Node& n)
        {
            bool varying = paramValues(n, 0);
            varying = paramValues(n, 1) || varying;
            varying = paramValues(n, 2) || varying;
            double nyquist = sampleRate / 2;
            double b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
            auto coefficients = [&](int i)
            {
                double normalized = double(n.params[0].values[i]) / nyquist;
                double detune = n.params[2].values[i];
                if (detune != 0.0)
                {
                    normalized *= std::exp2(detune / 1200.0);
                }
                double q = n.params[1].values[i];
                double c0 = 0, c1 = 0, c2 = 0, d0 = 1, d1 = 0, d2 = 0;
                if (n.biquadType == BIQUAD_BANDPASS)
                {
                    if (normalized > 0 && normalized < 1)
                    {
                        if (q > 0)
                        {
                            double w0 = PI * normalized;
                            double alpha = std::sin(w0) / (2 * q);
                            double k = std::cos(w0);
                            c0 = alpha;
                            c1 = 0;
                            c2 = -alpha;
                            d0 = 1 + alpha;
                            d1 = -2 * k;
                            d2 = 1 - alpha;
                        }
                        else
                        {
                            c0 = 1;
                        }
                    }
                }
                else
                {
                    double cutoff = std::min(1.0, std::max(0.0, normalized));
                    if (cutoff == 1)
                    {
                        if (n.biquadType == BIQUAD_LOWPASS)
                        {
                            c0 = 1;
                        }
                    }
                    else if (cutoff > 0)
                    {
                        double resonance = std::pow(10.0, q / 20);
                        double theta = PI * cutoff;
                        double alpha = std::sin(theta) / (2 * resonance);
                        double cosw = std::cos(theta);
                        if (n.biquadType == BIQUAD_LOWPASS)
                        {
                            double beta = (1 - cosw) / 2;
                            c0 = beta;
                            c1 = 2 * beta;
                            c2 = beta;
                        }
                        else
                        {
                            double beta = (1 + cosw) / 2;
                            c0 = beta;
                            c1 = -2 * beta;
                            c2 = beta;
                        }
                        d0 = 1 + alpha;
                        d1 = -2 * cosw;
                        d2 = 1 - alpha;
                    }
                    else if (n.biquadType == BIQUAD_HIGHPASS)
                    {
                        c0 = 1;
                    }
                }
                double scale = 1.0 / d0;
                b0 = c0 * scale;
                b1 = c1 * scale;
                b2 = c2 * scale;
                a1 = d1 * scale;
                a2 = d2 * scale;
            };
            // Per frame while a parameter varies: worked out once for every channel, and again only where the
            // frequency, Q or detune differ from the frame before (the same inputs give the same coefficients).
            static thread_local double cb0[QUANTUM], cb1[QUANTUM], cb2[QUANTUM], ca1[QUANTUM], ca2[QUANTUM];
            coefficients(0);
            cb0[0] = b0; cb1[0] = b1; cb2[0] = b2; ca1[0] = a1; ca2[0] = a2;
            if (varying)
            {
                const float* f = n.params[0].values;
                const float* q = n.params[1].values;
                const float* d = n.params[2].values;
                for (int i = 1; i < QUANTUM; i++)
                {
                    if (f[i] != f[i - 1] || q[i] != q[i - 1] || d[i] != d[i - 1])
                    {
                        coefficients(i);
                    }
                    cb0[i] = b0; cb1[i] = b1; cb2[i] = b2; ca1[i] = a1; ca2[i] = a2;
                }
            }
            n.out.channels = n.in.channels;
            for (int c = 0; c < n.in.channels; c++)
            {
                double x1 = n.x1[c], x2 = n.x2[c], y1 = n.y1[c], y2 = n.y2[c];
                for (int i = 0; i < QUANTUM; i++)
                {
                    int j = varying ? i : 0;
                    float x = n.in.data[c][i];
                    float y = float(cb0[j] * x + cb1[j] * x1 + cb2[j] * x2 - ca1[j] * y1 - ca2[j] * y2);
                    n.out.data[c][i] = y;
                    x2 = x1;
                    x1 = x;
                    y2 = y1;
                    y1 = y;
                }
                n.x1[c] = x1;
                n.x2[c] = x2;
                n.y1[c] = y1;
                n.y2[c] = y2;
            }
        }

        void processPanner(Node& n)
        {
            paramValues(n, 0);
            const float* pan = n.params[0].values;
            n.out.channels = 2;
            for (int i = 0; i < QUANTUM; i++)
            {
                double p = std::min(1.0, std::max(-1.0, double(pan[i])));
                if (n.in.channels == 1)
                {
                    double angle = (p * 0.5 + 0.5) * (PI / 2);
                    float x = n.in.data[0][i];
                    n.out.data[0][i] = float(x * std::cos(angle));
                    n.out.data[1][i] = float(x * std::sin(angle));
                }
                else
                {
                    float l = n.in.data[0][i], r = n.in.data[1][i];
                    if (p <= 0)
                    {
                        double angle = (p + 1) * (PI / 2);
                        n.out.data[0][i] = float(l + r * std::cos(angle));
                        n.out.data[1][i] = float(r * std::sin(angle));
                    }
                    else
                    {
                        double angle = p * (PI / 2);
                        n.out.data[0][i] = float(l * std::cos(angle));
                        n.out.data[1][i] = float(r + l * std::sin(angle));
                    }
                }
            }
        }

        // the input goes into the ring, then the output is read from delayTime back (linearly interpolated)
        void processDelay(Node& n)
        {
            paramValues(n, 0);
            int length = int(n.ring[0].size());
            int channels = n.in.channels;
            for (int i = 0; i < QUANTUM; i++)
            {
                int w = (n.writeIndex + i) % length;
                n.ring[0][w] = n.in.data[0][i];
                n.ring[1][w] = n.in.data[channels - 1][i];
            }
            n.out.channels = channels;
            for (int i = 0; i < QUANTUM; i++)
            {
                double delayFrames = double(n.params[0].values[i]) * sampleRate;
                double read = double(n.writeIndex + i) - delayFrames;
                while (read < 0)
                {
                    read += length;
                }
                int i1 = int(read);
                double f = read - i1;
                i1 %= length;
                int i2 = (i1 + 1) % length;
                for (int c = 0; c < channels; c++)
                {
                    n.out.data[c][i] = float((1 - f) * n.ring[c][i1] + f * n.ring[c][i2]);
                }
            }
            n.writeIndex = (n.writeIndex + QUANTUM) % length;
        }

        void processShaper(Node& n)
        {
            n.out.channels = n.in.channels;
            int length = int(n.curve.size());
            for (int c = 0; c < n.in.channels; c++)
            {
                for (int i = 0; i < QUANTUM; i++)
                {
                    float x = n.in.data[c][i];
                    if (length == 0)
                    {
                        n.out.data[c][i] = x;
                        continue;
                    }
                    double v = (length - 1) * 0.5 * (double(x) + 1);
                    float y;
                    if (v < 0)
                    {
                        y = n.curve[0];
                    }
                    else if (v >= length - 1)
                    {
                        y = n.curve[length - 1];
                    }
                    else
                    {
                        int k = int(std::floor(v));
                        double f = v - k;
                        y = float((1 - f) * n.curve[k] + f * n.curve[k + 1]);
                    }
                    n.out.data[c][i] = y;
                }
            }
        }

        void processConvolver(Node& n)
        {
            n.out.channels = 2;
            if (!n.impulse)
            {
                n.out.silence(2);
                return;
            }
            for (int c = 0; c < 2; c++)
            {
                const float* in = n.in.data[n.in.channels == 1 ? 0 : c];
                n.conv[c].process(in, n.out.data[c]);
            }
        }

        // ---- the compressor: Chrome's DynamicsCompressorKernel

        double kneeCurve(const Node::Compressor& s, double x, double k) const
        {
            if (x < s.linearThreshold)
            {
                return x;
            }
            return s.linearThreshold + (1 - std::exp(-k * (x - s.linearThreshold))) / k;
        }

        double saturate(const Node::Compressor& s, double x, double k) const
        {
            if (x < s.kneeThreshold)
            {
                return kneeCurve(s, x, k);
            }
            double xDb = linearToDb(x);
            double yDb = s.ykneeThresholdDb + s.slope * (xDb - s.kneeThresholdDb);
            return dbToLinear(yDb);
        }

        double slopeAt(const Node::Compressor& s, double x, double k) const
        {
            if (x < s.linearThreshold)
            {
                return 1;
            }
            double x2 = x * 1.001;
            double xDb = linearToDb(x);
            double x2Db = linearToDb(x2);
            double yDb = linearToDb(kneeCurve(s, x, k));
            double y2Db = linearToDb(kneeCurve(s, x2, k));
            return (y2Db - yDb) / (x2Db - xDb);
        }

        double kAtSlope(const Node::Compressor& s, double desiredSlope) const
        {
            double xDb = s.threshold + s.knee;
            double x = dbToLinear(xDb);
            double minK = 0.1, maxK = 10000;
            double k = 5;
            for (int i = 0; i < 15; i++)
            {
                double slope = slopeAt(s, x, k);
                if (slope < desiredSlope)
                {
                    maxK = k;
                }
                else
                {
                    minK = k;
                }
                k = std::sqrt(minK * maxK);
            }
            return k;
        }

        void updateCurve(Node::Compressor& s, double threshold, double knee, double ratio)
        {
            if (threshold == s.threshold && knee == s.knee && ratio == s.ratio)
            {
                return;
            }
            s.threshold = threshold;
            s.knee = knee;
            s.ratio = ratio;
            s.linearThreshold = dbToLinear(threshold);
            s.slope = 1 / ratio;
            s.kneeThresholdDb = threshold + knee;
            s.kneeThreshold = dbToLinear(s.kneeThresholdDb);
            s.k = kAtSlope(s, 1 / ratio);
            s.ykneeThresholdDb = linearToDb(kneeCurve(s, s.kneeThreshold, s.k));
        }

        void processCompressor(Node& n)
        {
            for (int p = 0; p < 5; p++)
            {
                paramValues(n, p);
            }
            Node::Compressor& s = n.comp;
            updateCurve(s, n.params[0].values[0], n.params[1].values[0], n.params[2].values[0]);
            double attackTime = std::max(0.001, double(n.params[3].values[0]));
            double releaseTime = n.params[4].values[0];

            double fullRangeGain = saturate(s, 1.0, s.k);
            double fullRangeMakeupGain = std::pow(1 / fullRangeGain, 0.6);
            double masterLinearGain = fullRangeMakeupGain;

            double attackFrames = attackTime * sampleRate;
            double releaseFrames = sampleRate * releaseTime;
            double satReleaseFrames = 0.0025 * sampleRate;

            // the release curve: a polynomial through the release zones
            double y1 = releaseFrames * 0.09, y2 = releaseFrames * 0.16, y3 = releaseFrames * 0.42, y4 = releaseFrames * 0.98;
            double kA = 0.9999999999999998 * y1 + 1.8432219684323923e-16 * y2 - 1.9373394351676423e-16 * y3 + 8.824516011816245e-18 * y4;
            double kB = -1.5788320352845888 * y1 + 2.3305837032074286 * y2 - 0.9141194204840429 * y3 + 0.1623677525612032 * y4;
            double kC = 0.5334142869106424 * y1 - 1.272736789213631 * y2 + 0.9258856042207512 * y3 - 0.18656310191776226 * y4;
            double kD = 0.08783463138207234 * y1 - 0.1694162967925622 * y2 + 0.08588057951595272 * y3 - 0.00429891410546283 * y4;
            double kE = -0.042416883008123074 * y1 + 0.1115693827987602 * y2 - 0.09764676325265872 * y3 + 0.028494263462021576 * y4;

            constexpr int DIVISION = 32;
            constexpr int DELAY_MASK = 1023;
            int preDelayFrames = int(0.006 * sampleRate);
            int channels = n.in.channels;
            n.out.channels = channels;

            for (int d = 0; d < QUANTUM / DIVISION; d++)
            {
                double desiredGain = s.detectorAverage;
                double scaledDesiredGain = std::asin(desiredGain) / (PI / 2);
                double envelopeRate;
                bool releasing = scaledDesiredGain > s.compressorGain;
                double compressionDiffDb = linearToDb(s.compressorGain / scaledDesiredGain);
                if (releasing)
                {
                    s.maxAttackCompressionDiffDb = -1;
                    if (!std::isfinite(compressionDiffDb))
                    {
                        compressionDiffDb = -1;
                    }
                    double x = std::min(0.0, std::max(-12.0, compressionDiffDb));
                    x = 0.25 * (x + 12);
                    double x2 = x * x, x3 = x2 * x, x4 = x2 * x2;
                    double release = kA + kB * x + kC * x2 + kD * x3 + kE * x4;
                    constexpr double SPACING_DB = 5;
                    double dbPerFrame = SPACING_DB / release;
                    envelopeRate = dbToLinear(dbPerFrame);
                }
                else
                {
                    if (!std::isfinite(compressionDiffDb))
                    {
                        compressionDiffDb = 1;
                    }
                    if (s.maxAttackCompressionDiffDb == -1 || s.maxAttackCompressionDiffDb < compressionDiffDb)
                    {
                        s.maxAttackCompressionDiffDb = compressionDiffDb;
                    }
                    double effAttenDiffDb = std::max(0.5, s.maxAttackCompressionDiffDb);
                    double x = 0.25 / effAttenDiffDb;
                    envelopeRate = 1 - std::pow(x, 1 / attackFrames);
                }

                for (int i = d * DIVISION; i < (d + 1) * DIVISION; i++)
                {
                    int w = s.writeIndex;
                    int r = (w - preDelayFrames) & DELAY_MASK;
                    double compressorInput = 0;
                    for (int c = 0; c < channels; c++)
                    {
                        float x = n.in.data[c][i];
                        s.delay[c][w] = x;
                        compressorInput = std::max(compressorInput, double(std::fabs(x)));
                    }
                    s.writeIndex = (w + 1) & DELAY_MASK;

                    double absInput = compressorInput;
                    double shapedInput = saturate(s, absInput, s.k);
                    double attenuation = absInput <= 0.0001 ? 1 : shapedInput / absInput;
                    double attenuationDb = std::max(2.0, -linearToDb(attenuation));
                    double dbPerFrame = attenuationDb / satReleaseFrames;
                    double satReleaseRate = dbToLinear(dbPerFrame) - 1;
                    bool isRelease = attenuation > s.detectorAverage;
                    double rate = isRelease ? satReleaseRate : 1;
                    s.detectorAverage += (attenuation - s.detectorAverage) * rate;
                    s.detectorAverage = std::min(1.0, s.detectorAverage);
                    if (!std::isfinite(s.detectorAverage))
                    {
                        s.detectorAverage = 1;
                    }

                    if (envelopeRate < 1)
                    {
                        s.compressorGain += (scaledDesiredGain - s.compressorGain) * envelopeRate;
                    }
                    else
                    {
                        s.compressorGain *= envelopeRate;
                        s.compressorGain = std::min(1.0, s.compressorGain);
                    }
                    double postWarpCompressorGain = std::sin((PI / 2) * s.compressorGain);
                    double totalGain = masterLinearGain * postWarpCompressorGain;
                    for (int c = 0; c < channels; c++)
                    {
                        n.out.data[c][i] = float(s.delay[c][r] * totalGain);
                    }
                }
            }
        }

        // ---- sources

        // [from, to) of the quantum the source sounds in; false when silent all through
        // a source no one pulls ends at its stop time, or a buffer that doesn't loop once it would have run out
        void endUnheard(Node& n)
        {
            int from, to;
            if (!sounding(n, from, to) || n.kind != KIND_BUFFER_SOURCE || n.loop || !n.buffer)
            {
                return;
            }
            const Buffer& b = *n.buffer;
            double rate = std::fabs(n.params[0].last * std::exp2(n.params[1].last / 1200.0));
            double left = (double(b.length) - n.offset * b.rate) / b.rate / std::max(1e-9, rate);
            if (now() + double(QUANTUM) / sampleRate >= n.startTime + left)
            {
                n.ended = true;
            }
        }

        bool sounding(Node& n, int& from, int& to)
        {
            from = 0;
            to = QUANTUM;
            if (!n.started || n.ended)
            {
                return false;
            }
            double startFrame = std::ceil(n.startTime * sampleRate - 1e-9);
            double stopFrame = std::ceil(n.stopTime * sampleRate - 1e-9);
            double q = double(frame);
            if (startFrame >= q + QUANTUM)
            {
                return false;
            }
            if (stopFrame <= q)
            {
                n.ended = true;
                return false;
            }
            if (startFrame > q)
            {
                from = int(startFrame - q);
            }
            if (stopFrame < q + QUANTUM)
            {
                to = int(stopFrame - q);
            }
            return from < to;
        }

        void processBufferSource(Node& n)
        {
            int from, to;
            const Buffer* b = n.buffer.get();
            n.out.silence(b ? b->channels : 1);
            // (as Chrome: a source works out its parameters, pulling what is connected to them, only while
            // it sounds)
            if (!b || !sounding(n, from, to))
            {
                return;
            }
            paramValues(n, 0);
            paramValues(n, 1);
            double rate = double(n.params[0].values[0]) * std::exp2(double(n.params[1].values[0]) / 1200.0);
            double pitch = rate * b->rate / sampleRate;
            if (!n.playing)
            {
                n.playing = true;
                // a start between frames reads the buffer from where it would be at the first frame
                double startFrame = std::ceil(n.startTime * sampleRate - 1e-9);
                double offsetFrames = std::min(double(b->length), std::max(0.0, n.offset * b->rate));
                // (a start a rounding error past its frame: from the offset itself)
                n.readIndex = std::max(0.0, offsetFrames + (startFrame - n.startTime * sampleRate) * pitch);
                if (n.loop && b->length > 0)
                {
                    n.readIndex = std::fmod(n.readIndex, double(b->length));
                }
            }
            int length = b->length;
            for (int i = from; i < to; i++)
            {
                if (!n.loop && length > 1 && n.readIndex >= length - 1 && n.readIndex <= length && pitch != 1.0)
                {
                    // past the last frame (not looping): Chrome carries on the last two frames' slope
                    double f = n.readIndex - (length - 1);
                    for (int c = 0; c < b->channels; c++)
                    {
                        const float* data = b->data[c].data();
                        n.out.data[c][i] = float(data[length - 1] + f * (double(data[length - 1]) - data[length - 2]));
                    }
                    n.readIndex += pitch;
                    continue;
                }
                if (n.readIndex >= length || n.readIndex < 0)
                {
                    if (!n.loop || length == 0)
                    {
                        n.ended = true;
                        break;
                    }
                    n.readIndex = std::fmod(n.readIndex, double(length));
                    if (n.readIndex < 0)
                    {
                        n.readIndex += length;
                    }
                }
                int i1 = int(n.readIndex);
                double f = n.readIndex - i1;
                int i2 = i1 + 1;
                if (i2 >= length)
                {
                    i2 = n.loop ? i2 - length : i1;
                }
                for (int c = 0; c < b->channels; c++)
                {
                    const float* data = b->data[c].data();
                    n.out.data[c][i] = float((1 - f) * data[i1] + f * data[i2]);
                }
                n.readIndex += pitch;
            }
        }

        void processOscillator(Node& n)
        {
            int from, to;
            n.out.silence(1);
            if (!sounding(n, from, to))
            {
                return;
            }
            // (Chrome gives a start between frames its phase by the first frame only when neither parameter
            // is worked out frame by frame)
            bool subFrameStart = !n.params[0].perSample(double(frame)) && !n.params[1].perSample(double(frame));
            paramValues(n, 0);
            paramValues(n, 1);
            double nyquist = sampleRate / 2;
            bool first = !n.playing;
            n.playing = true;
            for (int i = from; i < to; i++)
            {
                // Chrome reads the quantum's parameter values from its first frame on, whatever frame the
                // oscillator starts at
                int v = i - from;
                double f = double(n.params[0].values[v]) * std::exp2(double(n.params[1].values[v]) / 1200.0);
                f = std::min(nyquist, std::max(-nyquist, f));
                if (first)
                {
                    // a start between frames: the phase it has by the first frame
                    first = false;
                    double startFrame = std::ceil(n.startTime * sampleRate - 1e-9);
                    n.phase = subFrameStart ? (startFrame - n.startTime * sampleRate) * f / sampleRate : 0.0;
                    n.phase -= std::floor(n.phase);
                }
                double angle = 2.0 * PI * n.phase;
                double s;
                if (n.periodic)
                {
                    s = 0.0;
                    for (size_t k = 1; k < n.harmonics.size(); k++)
                    {
                        if (double(k) * std::fabs(f) < nyquist)
                        {
                            s += n.harmonics[k] * std::sin(double(k) * angle);
                        }
                    }
                    s *= n.normalization;
                }
                else
                {
                    s = std::sin(angle);
                }
                n.out.data[0][i] = float(s);
                n.phase += f / sampleRate;
                n.phase -= std::floor(n.phase);
            }
        }

        void processConstant(Node& n)
        {
            int from, to;
            n.out.silence(1);
            if (!sounding(n, from, to))
            {
                return;
            }
            paramValues(n, 0);
            for (int i = from; i < to; i++)
            {
                n.out.data[0][i] = n.params[0].values[i];
            }
        }

        // one quantum: the queued commands, the graph pulled from the destination, the delays' inputs
        void renderQuantum(Bus& out)
        {
            {
                std::lock_guard<std::mutex> lock(mutex);
                taking.swap(pending);
            }
            for (Command& c : taking)
            {
                apply(c);
            }
            taking.clear();

            Node* destination = node(0);
            out = *pull(*destination);
            // Sources not reached this quantum aren't rendered (as in Chrome: their parameters stand still and
            // a buffer's play position doesn't move), but they still end on time.
            for (Node* s : sources)
            {
                if (s->renderedQuantum != frame)
                {
                    endUnheard(*s);
                }
            }
            frame += QUANTUM;
            time.store(now());

            // finished sources free what was tied to them
            std::vector<int> freeing;
            for (Node* s : sources)
            {
                if (s->ended && !s->endHandled)
                {
                    s->endHandled = true;
                    freeing.push_back(s->id);
                    for (int id : s->freeOnEnd)
                    {
                        freeing.push_back(id);
                    }
                }
            }
            for (int id : freeing)
            {
                Node* n = node(id);
                // a source freed on its end only if the caller asked for it (else it is the caller's to free)
                if (n && (n->kind != KIND_BUFFER_SOURCE && n->kind != KIND_OSCILLATOR && n->kind != KIND_CONSTANT))
                {
                    free(id);
                }
                else if (n && !n->freeOnEnd.empty())
                {
                    free(id);
                }
            }
        }

        void queue(Command&& c)
        {
            std::lock_guard<std::mutex> lock(mutex);
            pending.push_back(std::move(c));
        }
    };

    void dataCallback(ma_device* device, void* output, const void*, ma_uint32 frameCount)
    {
        Context* ctx = static_cast<Context*>(device->pUserData);
        float* out = static_cast<float*>(output);
        ma_uint32 taken = 0;
        if (!ctx->suspended.load())
        {
            uint64_t read = ctx->ringRead.load(std::memory_order_relaxed);
            uint64_t written = ctx->ringWritten.load(std::memory_order_acquire);
            taken = ma_uint32(std::min<uint64_t>(written - read, frameCount));
            for (ma_uint32 i = 0; i < taken; i++)
            {
                size_t at = size_t((read + i) % Context::RING_FRAMES) * 2;
                out[i * 2] = ctx->ring[at];
                out[i * 2 + 1] = ctx->ring[at + 1];
            }
            ctx->ringRead.store(read + taken, std::memory_order_release);
        }
        // suspended (time stands still), or the renderer behind: silence
        std::memset(out + size_t(taken) * 2, 0, sizeof(float) * 2 * (frameCount - taken));
    }

    // The renderer's thread: keeps RING_AHEAD frames queued, a quantum at a time, while not suspended.
    void renderAhead(Context* ctx)
    {
#if defined(__ANDROID__) || defined(__linux__)
        setpriority(PRIO_PROCESS, 0, -16);  // Android's THREAD_PRIORITY_AUDIO (ignored where not allowed)
#endif
        while (!ctx->stopping.load())
        {
            uint64_t written = ctx->ringWritten.load(std::memory_order_relaxed);
            uint64_t read = ctx->ringRead.load(std::memory_order_acquire);
            if (ctx->suspended.load() || written - read + QUANTUM > uint64_t(Context::RING_AHEAD))
            {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
                continue;
            }
            ctx->renderQuantum(ctx->played);
            for (int i = 0; i < QUANTUM; i++)
            {
                size_t at = size_t((written + i) % Context::RING_FRAMES) * 2;
                ctx->ring[at] = ctx->played.data[0][i];
                ctx->ring[at + 1] = ctx->played.data[1][i];
            }
            ctx->ringWritten.store(written + QUANTUM, std::memory_order_release);
        }
    }
}

using namespace webaudio;
using WebAudio = webaudio::Context;

extern "C"
{

    // A context at sampleRate: realtime (a playback device on the default output; null if none opens) or
    // offline (Donut_RenderWebAudioUntil renders it, keeping what reaches the destination for Donut_WriteWebAudioWav).
    DONUT_API WebAudio* Donut_CreateWebAudio(int realtime, double sampleRate)
    {
        auto ctx = std::make_unique<Context>();
        ctx->sampleRate = sampleRate;
        ctx->realtime = realtime != 0;
        ctx->create(0, KIND_DESTINATION, 0.0);
        if (ctx->realtime)
        {
            ma_device_config config = ma_device_config_init(ma_device_type_playback);
            config.playback.format = ma_format_f32;
            config.playback.channels = 2;
            config.sampleRate = ma_uint32(sampleRate);
            config.dataCallback = dataCallback;
            config.pUserData = ctx.get();
            ctx->ring.assign(size_t(Context::RING_FRAMES) * 2, 0.0f);
            ctx->renderer = std::thread(renderAhead, ctx.get());
            // Low latency first; if that device won't open or start, a conservative one. (On Android low
            // latency asks AAudio for an MMAP stream, whose start can fail as "disconnected" when the
            // endpoint is taken, as on a Galaxy S23; the conservative profile goes through the mixer.)
            const ma_performance_profile profiles[] = { ma_performance_profile_low_latency, ma_performance_profile_conservative };
            for (ma_performance_profile profile : profiles)
            {
                config.performanceProfile = profile;
                if (ma_device_init(nullptr, &config, &ctx->device) != MA_SUCCESS)
                {
                    continue;
                }
                if (ma_device_start(&ctx->device) == MA_SUCCESS)
                {
                    ctx->deviceOpen = true;
                    break;
                }
                ma_device_uninit(&ctx->device);
            }
            if (!ctx->deviceOpen)
            {
                ctx->stopping.store(true);
                ctx->renderer.join();
                return nullptr;
            }
        }
        return ctx.release();
    }

    DONUT_API void Donut_DestroyWebAudio(WebAudio* webAudio)
    {
        Context* ctx = webAudio;
        if (!ctx)
        {
            return;
        }
        if (ctx->deviceOpen)
        {
            ma_device_uninit(&ctx->device);
        }
        if (ctx->renderer.joinable())
        {
            ctx->stopping.store(true);
            ctx->renderer.join();
        }
        delete ctx;
    }

    // currentTime: seconds rendered so far
    DONUT_API double Donut_GetWebAudioTime(WebAudio* webAudio)
    {
        return webAudio->time.load();
    }

    DONUT_API double Donut_GetWebAudioSampleRate(WebAudio* webAudio)
    {
        return webAudio->sampleRate;
    }

    // A realtime context stops rendering (time stands still, the device plays silence) while suspended.
    DONUT_API void Donut_SuspendWebAudio(WebAudio* webAudio, int suspended)
    {
        webAudio->suspended.store(suspended != 0);
    }

    // A node of the kind (GL_NODE_*), `a` its construction option (a biquad's type, a delay's maximum);
    // its id (0 is the destination).
    DONUT_API int Donut_CreateWebAudioNode(WebAudio* webAudio, int kind, double a)
    {
        Context* ctx = webAudio;
        Command c{ Command::CREATE };
        c.node = ctx->nextNode++;
        c.op = kind;
        c.a = a;
        int id = c.node;
        if (kind == KIND_CONVOLVER)
        {
            ctx->callerConvolvers.insert(id);
        }
        ctx->queue(std::move(c));
        return id;
    }

    // Connects a node's output to another's input (param -1) or to one of its parameters.
    DONUT_API void Donut_ConnectWebAudio(WebAudio* webAudio, int from, int to, int param)
    {
        Command c{ Command::CONNECT };
        c.node = from;
        c.other = to;
        c.index = param;
        webAudio->queue(std::move(c));
    }

    // Disconnects that connection, or (to -1) every connection from the node's output.
    DONUT_API void Donut_DisconnectWebAudio(WebAudio* webAudio, int from, int to, int param)
    {
        Command c{ Command::DISCONNECT };
        c.node = from;
        c.other = to;
        c.index = param;
        webAudio->queue(std::move(c));
    }

    // Disconnects the node from everything and lets it go.
    DONUT_API void Donut_FreeWebAudioNode(WebAudio* webAudio, int node)
    {
        webAudio->callerConvolvers.erase(node);
        Command c{ Command::FREE };
        c.node = node;
        webAudio->queue(std::move(c));
    }

    // When the source ends (its stop time or the end of a buffer that doesn't loop), the source and `node`
    // go: the original's `source.onended = () => node.disconnect()`.
    DONUT_API void Donut_FreeWebAudioNodeOnEnd(WebAudio* webAudio, int source, int node)
    {
        Command c{ Command::FREE_ON_END };
        c.node = source;
        c.other = node;
        webAudio->queue(std::move(c));
    }

    // An AudioParam call (GL_PARAM_*): the value setter (time = currentTime), setValueAtTime,
    // linearRampToValueAtTime, setTargetAtTime (tau) or cancelScheduledValues (time).
    DONUT_API void Donut_SetWebAudioParam(WebAudio* webAudio, int node, int param, int op, double value, double time, double tau)
    {
        Command c{ Command::PARAM };
        c.node = node;
        c.index = param;
        c.op = op;
        c.a = value;
        c.b = time;
        c.c = tau;
        webAudio->queue(std::move(c));
    }

    // An AudioBuffer: `channels` (1 or 2) of `length` frames at `rate`; fill it with Donut_SetWebAudioBufferData
    // before giving it to a node.
    DONUT_API int Donut_CreateWebAudioBuffer(WebAudio* webAudio, int channels, int length, double rate)
    {
        Context* ctx = webAudio;
        auto b = std::make_shared<Buffer>();
        b->channels = std::min(2, std::max(1, channels));
        b->length = length;
        b->rate = rate;
        for (int c = 0; c < b->channels; c++)
        {
            b->data[c].assign(length, 0.0f);
        }
        int id = ctx->nextBuffer++;
        ctx->buffers[id] = b;
        return id;
    }

    DONUT_API void Donut_SetWebAudioBufferData(WebAudio* webAudio, int buffer, int channel, const float* data)
    {
        Context* ctx = webAudio;
        auto it = ctx->buffers.find(buffer);
        if (it == ctx->buffers.end() || channel >= it->second->channels)
        {
            return;
        }
        std::memcpy(it->second->data[channel].data(), data, sizeof(float) * it->second->length);
    }

    // A buffer source's buffer, or a convolver's impulse response (used as it is: normalize false).
    DONUT_API void Donut_SetWebAudioNodeBuffer(WebAudio* webAudio, int node, int buffer)
    {
        Context* ctx = webAudio;
        auto it = ctx->buffers.find(buffer);
        if (it == ctx->buffers.end())
        {
            return;
        }
        Command c{ Command::SET_BUFFER };
        c.node = node;
        c.buffer = it->second;
        if (ctx->callerConvolvers.count(node) != 0)
        {
            // (the partitioning and the transforms of a long response would hold up a quantum)
            const Buffer& b = *c.buffer;
            c.channels = std::make_shared<std::vector<ConvolverChannel>>(2);
            for (int ch = 0; ch < 2; ch++)
            {
                (*c.channels)[ch].init(b.data[std::min(ch, b.channels - 1)].data(), b.length);
            }
        }
        ctx->queue(std::move(c));
    }

    // A biquad's type (GL_BIQUAD_*), if it changes after creation.
    DONUT_API void Donut_SetWebAudioBiquadType(WebAudio* webAudio, int node, int type)
    {
        Command c{ Command::SET_TYPE };
        c.node = node;
        c.op = type;
        webAudio->queue(std::move(c));
    }

    DONUT_API void Donut_SetWebAudioLoop(WebAudio* webAudio, int node, int loop)
    {
        Command c{ Command::SET_LOOP };
        c.node = node;
        c.op = loop;
        webAudio->queue(std::move(c));
    }

    // A wave shaper's curve (no oversampling).
    DONUT_API void Donut_SetWebAudioCurve(WebAudio* webAudio, int node, const float* curve, int length)
    {
        Command c{ Command::SET_CURVE };
        c.node = node;
        c.data = std::make_shared<std::vector<float>>(curve, curve + length);
        webAudio->queue(std::move(c));
    }

    // An oscillator's periodic wave: sine terms only (createPeriodicWave(zeros, imag)), normalized.
    DONUT_API void Donut_SetWebAudioPeriodicWave(WebAudio* webAudio, int node, const float* imag, int length)
    {
        Command c{ Command::SET_WAVE };
        c.node = node;
        c.data = std::make_shared<std::vector<float>>(imag, imag + length);
        webAudio->queue(std::move(c));
    }

    // start(when, offset) of a source (offset: a buffer source's, in seconds).
    DONUT_API void Donut_StartWebAudioSource(WebAudio* webAudio, int node, double when, double offset)
    {
        Command c{ Command::START };
        c.node = node;
        c.a = when;
        c.b = offset;
        webAudio->queue(std::move(c));
    }

    DONUT_API void Donut_StopWebAudioSource(WebAudio* webAudio, int node, double when)
    {
        Command c{ Command::STOP };
        c.node = node;
        c.a = when;
        webAudio->queue(std::move(c));
    }

    // An offline context renders quanta until its time reaches `time` (rounded up to a quantum), keeping
    // what reaches the destination if recording.
    DONUT_API void Donut_RenderWebAudioUntil(WebAudio* webAudio, double time)
    {
        Context* ctx = webAudio;
        if (ctx->realtime)
        {
            return;
        }
        Bus out;
        while (ctx->now() < time - 1e-9)
        {
            ctx->renderQuantum(out);
            if (ctx->recordingOn)
            {
                for (int i = 0; i < QUANTUM; i++)
                {
                    ctx->recording.push_back(out.data[0][i]);
                    ctx->recording.push_back(out.data[1][i]);
                }
            }
        }
    }

    DONUT_API void Donut_RecordWebAudio(WebAudio* webAudio, int on)
    {
        webAudio->recordingOn = on != 0;
    }

    // The recording (interleaved stereo frames from `from` seconds on) as a 32-bit float WAV file; 1 if written.
    DONUT_API int Donut_WriteWebAudioWav(WebAudio* webAudio, const char* path, double from)
    {
        Context* ctx = webAudio;
        FILE* file = std::fopen(path, "wb");
        if (!file)
        {
            return 0;
        }
        size_t skip = std::min(ctx->recording.size(), size_t(std::llround(from * ctx->sampleRate)) * 2);
        uint32_t bytes = uint32_t((ctx->recording.size() - skip) * sizeof(float));
        uint32_t rate = uint32_t(ctx->sampleRate);
        auto u32 = [&](uint32_t v) { std::fwrite(&v, 4, 1, file); };
        auto u16 = [&](uint16_t v) { std::fwrite(&v, 2, 1, file); };
        std::fwrite("RIFF", 1, 4, file);
        u32(36 + bytes);
        std::fwrite("WAVEfmt ", 1, 8, file);
        u32(16);
        u16(3);         // IEEE float
        u16(2);
        u32(rate);
        u32(rate * 8);
        u16(8);
        u16(32);
        std::fwrite("data", 1, 4, file);
        u32(bytes);
        std::fwrite(ctx->recording.data() + skip, 1, bytes, file);
        std::fclose(file);
        return 1;
    }
}
