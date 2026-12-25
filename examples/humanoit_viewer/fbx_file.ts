// Binary FBX files, and the .zip archives they come in: their bytes, and an FBX file's nodes, which are read where they are when
// they're asked for. What's broken throws an Error.
//
// Imported with `import { FbxNode, FileBytes } from "./fbx_file";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter } from "./gltf_character";

const TWO_32 = 4294967296.0;
// The most bytes that are unpacked at once.
const LARGEST = 536870912.0;
const FBX_MAGIC = "Kaydara FBX Binary  ";
const FBX_VERSION: int = 23;

// The types of an FBX property that are looked for.
const TYPE_STRING: int = 83; // S
const TYPE_RAW: int = 82; // R
const TYPE_BOOL: int = 67; // C
const TYPE_BYTE: int = 66; // B
const TYPE_SHORT: int = 89; // Y
const TYPE_INT: int = 73; // I
const TYPE_LONG: int = 76; // L
const TYPE_FLOAT: int = 70; // F
const TYPE_DOUBLE: int = 68; // D
// An array's is that of its numbers in lower case.
const ARRAY: int = 32;
// Bytes of an array before its numbers.
const ARRAY_HEAD: int = 13;

// Bytes of a number of a type, 0 for the others.
function sizeOf(type: int): int {
    if (type == TYPE_LONG || type == TYPE_DOUBLE) {
        return 8;
    }
    if (type == TYPE_INT || type == TYPE_FLOAT) {
        return 4;
    }
    if (type == TYPE_SHORT) {
        return 2;
    }
    return type == TYPE_BOOL || type == TYPE_BYTE ? 1 : 0;
}

// A file in memory, its numbers little-endian.
@final
export class FileBytes {
    bytes: u8[] = [];
    // The powers of two of a float's exponents.
    private powers: number[] = [];

    constructor() {
        let power = Math.pow(2.0, -149.0);
        this.powers.push(power);
        for (let i = 1; i < 256; i++) {
            this.powers.push(power);
            power *= 2.0;
        }
    }

    load(path: string) {
        const file = fs.readFileSync(path);
        const size: int = file.length;
        this.bytes = [];
        this.bytes.length = size;
        for (let i = 0; i < size; i++) {
            this.bytes[i] = file[i];
        }
    }

    // As size bytes of a file, which stored bytes of from's have packed: by zlib, with its header or not, or not at all.
    unpack(from: FileBytes, at: int, stored: int, packed: boolean, header: boolean, size: number) {
        from.need(at, stored);
        if (size > LARGEST || (!packed && stored < size)) {
            throw new Error("what's packed in it has a wrong size");
        }
        const count: int = <int>size;
        this.bytes = [];
        this.bytes.length = count;
        if (count == 0) {
            return;
        }
        if (!packed) {
            for (let i = 0; i < count; i++) {
                this.bytes[i] = from.bytes[at + i];
            }
        } else if (stored == 0 || !GltfCharacter.inflate(Ref(from.bytes[at]), stored, header, Ref(this.bytes[0]), count)) {
            throw new Error("it can't be unpacked");
        }
    }

    need(at: number, count: number) {
        if (at < 0.0 || count < 0.0 || at + count > this.bytes.length) {
            throw new Error("the file ends early");
        }
    }

    u8(at: int): int {
        this.need(at, 1.0);
        return this.bytes[at];
    }

    u16(at: int): int {
        this.need(at, 2.0);
        return <int>this.bytes[at] | (<int>this.bytes[at + 1] << 8);
    }

    i32(at: int): int {
        this.need(at, 4.0);
        return <int>this.bytes[at] | (<int>this.bytes[at + 1] << 8) | (<int>this.bytes[at + 2] << 16) | (<int>this.bytes[at + 3] << 24);
    }

    u32(at: int): number {
        const value = this.i32(at);
        return value < 0 ? value + TWO_32 : value;
    }

    // Exact up to 2^53, as sizes, times and the numbers of an FBX file's objects are.
    i64(at: int): number {
        return this.i32(at + 4) * TWO_32 + this.u32(at);
    }

    // Those that aren't finite don't come up.
    f32(at: int): number {
        const bits = this.i32(at);
        const exponent = (bits >> 23) & 255;
        const fraction = bits & 0x7fffff;
        const size = (exponent == 0 ? fraction : fraction + 0x800000) * this.powers[exponent];
        return bits < 0 ? -size : size;
    }

    f64(at: int): number {
        const high = this.i32(at + 4);
        const exponent = (high >> 20) & 2047;
        if (exponent == 0) {
            return 0.0;
        }
        const size = (((high & 0xfffff) + 0x100000) * TWO_32 + this.u32(at)) * Math.pow(2.0, exponent - 1075.0);
        return high < 0 ? -size : size;
    }

    // UTF-8.
    text(at: int, length: int): string {
        this.need(at, length);
        const part = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
            part[i] = this.bytes[at + i];
        }
        return new TextDecoder().decode(part);
    }

    // Whether that's what is there.
    has(at: int, letters: string): boolean {
        if (at < 0 || at + letters.length > this.bytes.length) {
            return false;
        }
        for (let i = 0; i < letters.length; i++) {
            if (letters.charCodeAt(i) != <int>this.bytes[at + i]) {
                return false;
            }
        }
        return true;
    }

    // The number of a type there.
    number(at: int, type: int): number {
        if (type == TYPE_LONG) {
            return this.i64(at);
        }
        if (type == TYPE_DOUBLE) {
            return this.f64(at);
        }
        if (type == TYPE_INT) {
            return this.i32(at);
        }
        if (type == TYPE_FLOAT) {
            return this.f32(at);
        }
        if (type == TYPE_SHORT) {
            const value = this.u16(at);
            return value < 0x8000 ? value : value - 0x10000;
        }
        return this.u8(at);
    }

    // Where an FBX file's first node is, which its version is before.
    firstNode(): int {
        if (this.bytes.length < FBX_VERSION + 4 || !this.has(0, FBX_MAGIC)) {
            throw new Error("not a binary FBX file");
        }
        return FBX_VERSION + 4;
    }
}

// A node of an FBX file. The ones of a list, from where the first one is:
//     while (at < end && node.read(file, at)) { ...; at = node.end; }
@final
export class FbxNode {
    // Where its children start, and where it ends.
    children: int = 0;
    end: int = 0;
    private name: int = 0;
    private nameLength: int = 0;
    private values: int = 0;
    private count: int = 0;

    // The node that starts there; false at a list's end.
    read(file: FileBytes, at: int): boolean {
        const wide = file.u32(FBX_VERSION) >= 7500.0;
        const step = wide ? 8 : 4;
        const end = wide ? file.i64(at) : file.u32(at);
        const count = wide ? file.i64(at + step) : file.u32(at + step);
        const length = wide ? file.i64(at + 2 * step) : file.u32(at + 2 * step);
        this.name = at + 3 * step + 1;
        this.nameLength = file.u8(this.name - 1);
        file.need(this.name, this.nameLength);
        if (end == 0.0) {
            return false;
        }
        this.values = this.name + this.nameLength;
        // A property has a byte at least.
        if (end < this.values || end > file.bytes.length || length < 0.0 || length > end - this.values || count < 0.0 || count > length) {
            throw new Error("its nodes are broken");
        }
        this.count = <int>count;
        this.children = this.values + <int>length;
        this.end = <int>end;
        return true;
    }

    isCalled(file: FileBytes, name: string): boolean {
        return name.length == this.nameLength && file.has(this.name, name);
    }

    // Its first child of a name into child; false if it has none.
    find(file: FileBytes, name: string, child: FbxNode): boolean {
        let at = this.children;
        while (at < this.end && child.read(file, at)) {
            if (child.isCalled(file, name)) {
                return true;
            }
            at = child.end;
        }
        return false;
    }

    // Where a property is, which starts with its type; -1 if there's none.
    private property(file: FileBytes, index: int): int {
        if (index >= this.count) {
            return -1;
        }
        let at = this.values;
        for (let i = 0; i < index; i++) {
            const type = file.u8(at);
            let size: number = sizeOf(type);
            if (type == TYPE_STRING || type == TYPE_RAW) {
                size = 4.0 + file.u32(at + 1);
            } else if (size == 0.0 && sizeOf(type - ARRAY) > 0) {
                size = ARRAY_HEAD - 1.0 + file.u32(at + 9);
            } else if (size == 0.0) {
                throw new Error("a property of an unknown type");
            }
            file.need(at + 1, size);
            at += 1 + <int>size;
        }
        return at;
    }

    // A property that is a number, 0 if it isn't one.
    number(file: FileBytes, index: int): number {
        const at = this.property(file, index);
        if (at < 0) {
            return 0.0;
        }
        const type = file.u8(at);
        return sizeOf(type) > 0 ? file.number(at + 1, type) : 0.0;
    }

    // Three of them, from the fifth on, as the entries of a Properties70 have them.
    vector(file: FileBytes): number[] {
        return [this.number(file, 4), this.number(file, 5), this.number(file, 6)];
    }

    // Where the 8 bytes of a property that is an object's number are; there's none to find at -1.
    id(file: FileBytes, index: int): int {
        const at = this.property(file, index);
        return at >= 0 && file.u8(at) == TYPE_LONG ? at + 1 : -1;
    }

    // A property that is a text, up to the 0 after which a name has its object's type.
    text(file: FileBytes, index: int): string {
        const at = this.property(file, index);
        if (at < 0 || file.u8(at) != TYPE_STRING) {
            return "";
        }
        const size = file.u32(at + 1);
        file.need(at + 5, size);
        let length: int = 0;
        while (length < size && <int>file.bytes[at + 5 + length] != 0) {
            length++;
        }
        return file.text(at + 5, length);
    }

    isText(file: FileBytes, index: int, text: string): boolean {
        const at = this.property(file, index);
        return at >= 0 && file.u8(at) == TYPE_STRING && file.u32(at + 1) == text.length && file.has(at + 5, text);
    }

    // Adds the numbers of its first property, an array, to values: how many.
    addNumbers(file: FileBytes, values: number[]): int {
        const at = this.property(file, 0);
        if (at < 0) {
            return 0;
        }
        const type = file.u8(at) - ARRAY;
        const size = sizeOf(type);
        if (size == 0) {
            return 0;
        }
        const count = file.u32(at + 1);
        const stored = file.u32(at + 9);
        file.need(at + ARRAY_HEAD, stored);
        const numbers = new FileBytes();
        numbers.unpack(file, at + ARRAY_HEAD, <int>stored, file.u32(at + 5) != 0.0, true, count * size);
        for (let i = 0; i < count; i++) {
            values.push(numbers.number(i * size, type));
        }
        return <int>count;
    }
}

const ZIP_END = 0x06054b50;
const ZIP_END_SIZE: int = 22;
const ZIP_ENTRY = 0x02014b50;
const ZIP_ENTRY_SIZE: int = 46;
const ZIP_FILE_SIZE: int = 30;
const ZIP_STORED: int = 0;
const ZIP_DEFLATED: int = 8;

// The files of a .zip archive, by its directory at the end.
@final
export class ZipArchive {
    names: string[] = [];
    private entries: int[] = [];
    private archive: FileBytes = new FileBytes();

    open(path: string) {
        const zip = this.archive;
        zip.load(path);
        let end: int = zip.bytes.length - ZIP_END_SIZE;
        while (end > 0 && zip.i32(end) != ZIP_END) {
            end--;
        }
        if (end < 0 || zip.i32(end) != ZIP_END) {
            throw new Error("not a zip archive");
        }
        const count = zip.u16(end + 10);
        let entry = zip.i32(end + 16);
        for (let i = 0; i < count; i++) {
            if (zip.i32(entry) != ZIP_ENTRY) {
                throw new Error("the archive's directory is broken");
            }
            const length = zip.u16(entry + 28);
            this.names.push(zip.text(entry + ZIP_ENTRY_SIZE, length));
            this.entries.push(entry);
            entry += ZIP_ENTRY_SIZE + length + zip.u16(entry + 30) + zip.u16(entry + 32);
        }
    }

    // One of them into file.
    read(index: int, file: FileBytes) {
        const zip = this.archive;
        const entry = this.entries[index];
        const method = zip.u16(entry + 10);
        if (method != ZIP_STORED && method != ZIP_DEFLATED) {
            throw new Error("it's packed in another way");
        }
        const start = zip.i32(entry + 42);
        const data = start + ZIP_FILE_SIZE + zip.u16(start + 26) + zip.u16(start + 28);
        file.unpack(zip, data, zip.i32(entry + 20), method == ZIP_DEFLATED, false, zip.u32(entry + 24));
    }
}
