// A model file's bytes, and the little-endian numbers and names in them, for its readers (sdk_mesh.ts, meshlet_model.ts,
// ../examples/sakura_forest_ser/obj_model.ts). Offsets are in bytes; what's read has to be in the file (fits).
//
// Imported with `import { ModelBytes } from "../core/model_bytes";` (from examples/) and listed as core/model_bytes.ts in the
// example's add_tslang_example sources.

/// <reference path="donut_interop.d.ts" />

// The C library's.
@nodrops declare function memcpy(dst: Opaque, src: Opaque, size: index): Opaque;

const WORD: number = 4294967296.0;

@final
export class ModelBytes {
    readonly size: int;
    private bytes: u8[] = [];

    // Copies the file's. A 0 more is after them, where a text ends.
    constructor(data: Ref<u8>, byteSize: int) {
        this.size = byteSize > 0 ? byteSize : 0;
        this.bytes.length = this.size + 1;
        if (this.size > 0) {
            memcpy(<Opaque>Ref(this.bytes[0]), <Opaque>data, <index>this.size);
        }
        this.bytes[this.size] = 0;
    }

    // Whether size bytes from an offset on are in the file: numbers, as the file's own may be 64 bits.
    fits(offset: number, size: number): boolean {
        return offset <= this.size && size <= this.size - offset;
    }

    at(offset: int): Opaque {
        return <Opaque>Ref(this.bytes[offset]);
    }

    copy(offset: int, size: int, dst: Opaque) {
        if (size > 0) {
            memcpy(dst, this.at(offset), <index>size);
        }
    }

    byte(offset: int): int {
        return <int>this.bytes[offset];
    }

    short(offset: int): int {
        return this.byte(offset) | (this.byte(offset + 1) << 8);
    }

    // 32 bits, those of an unsigned one from 2^31 on negative.
    int(offset: int): int {
        return this.short(offset) | (this.short(offset + 2) << 16);
    }

    unsigned(offset: int): number {
        const value = <number>this.int(offset);
        return value < 0.0 ? value + WORD : value;
    }

    // An unsigned one of 64 bits.
    long(offset: int): number {
        return this.unsigned(offset + 4) * WORD + this.unsigned(offset);
    }

    float(offset: int): f32 {
        return Deref(<Ref<f32>>this.at(offset));
    }

    // A name in an array of so many bytes, which it may fill.
    text(offset: int, capacity: int): string {
        let length = 0;
        while (length < capacity && this.bytes[offset + length] != 0) {
            length++;
        }
        const letters = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
            letters[i] = this.bytes[offset + i];
        }
        return new TextDecoder().decode(letters);
    }
}
