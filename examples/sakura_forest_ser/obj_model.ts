// Wavefront OBJ models: the loader of DirectX-Graphics-Samples' D3D12RaytracingSakuraForestSER (its ObjModelLoader): objects by
// their `o` names (a name met again continues the object), positions, normals and texture coordinates, and triangles; then an
// object's triangles unindexed, three vertices each, as its GetObjectVerticesAndIndices hands them out.
//
// Imported with `import { ObjModel } from "./obj_model";` and listed in sakura_forest_ser's sources with core/model_bytes.ts.
//
// Copyright (c) Microsoft. All rights reserved.
// This code is licensed under the MIT License (MIT).

/// <reference path="../../core/donut_interop.d.ts" />

import { ModelBytes } from "../../core/model_bytes";

// The C library's.
@nodrops declare function strtof(text: Ref<u8>, end: Opaque | null): f32;

const NEWLINE: int = 10;
const RETURN: int = 13;
const SPACE: int = 32;
const TAB: int = 9;
const SLASH: int = 47;
const LETTER_F: int = 102;
const LETTER_N: int = 110;
const LETTER_O: int = 111;
const LETTER_T: int = 116;
const LETTER_V: int = 118;

// Ints of a face: the corners' positions, texture coordinates and normals, from 1 on and 0 for none.
const FACE: int = 9;

@final
class ObjObject {
    readonly positions: f32[] = [];
    readonly normals: f32[] = [];
    readonly texCoords: f32[] = [];
    readonly faces: int[] = [];

    constructor(readonly name: string) {}
}

// Reads a file's words, line by line.
@final
class ObjText {
    // Where in the file it is, and where its line ends.
    private at: int = 0;
    private end: int = 0;

    @keeps("file")
    constructor(private file: ModelBytes) {}

    // The next line; false after the last.
    nextLine(): boolean {
        const first = this.end;
        if (first >= this.file.size) {
            return false;
        }
        let end = first;
        while (end < this.file.size && this.file.byte(end) != NEWLINE) {
            end++;
        }
        this.at = first;
        this.end = end + 1;
        return true;
    }

    private get(at: int): int {
        return at < this.end && at < this.file.size ? this.file.byte(at) : NEWLINE;
    }

    // Whether the line starts with one or two letters (0 for no second) and a space; what's after them is next then.
    starts(first: int, second: int): boolean {
        const length = second == 0 ? 1 : 2;
        if (this.get(this.at) != first || (second != 0 && this.get(this.at + 1) != second) || this.get(this.at + length) != SPACE) {
            return false;
        }
        this.at += length + 1;
        return true;
    }

    // The rest of the line.
    rest(): string {
        let length = this.end - 1 - this.at;
        if (length > 0 && this.get(this.at + length - 1) == RETURN) {
            length--;
        }
        return this.file.text(this.at, length);
    }

    private skipSpaces() {
        while (this.get(this.at) == SPACE || this.get(this.at) == TAB) {
            this.at++;
        }
    }

    private inWord(): boolean {
        const letter = this.get(this.at);
        return letter != SPACE && letter != TAB && letter != RETURN && letter != NEWLINE;
    }

    // The next word as a number, 0 if there's none.
    number(): f32 {
        this.skipSpaces();
        if (!this.inWord()) {
            return <f32>0.0;
        }
        const value = strtof(<Ref<u8>>this.file.at(this.at), null);
        while (this.inWord()) {
            this.at++;
        }
        return value;
    }

    // A whole number, 0 if there's none.
    private whole(): int {
        let value: int = 0;
        let letter = this.get(this.at);
        while (letter >= 48 && letter <= 57) {
            value = value * 10 + letter - 48;
            this.at++;
            letter = this.get(this.at);
        }
        return value;
    }

    // A corner of a face, position/texture coordinates/normal, into the face's ints.
    corner(face: int[], corner: int) {
        this.skipSpaces();
        for (let part = 0; part < 3; part++) {
            face[part * 3 + corner] = this.whole();
            if (this.get(this.at) != SLASH) {
                break;
            }
            this.at++;
        }
        while (this.inWord()) {
            this.at++;
        }
    }
}

@final
export class ObjModel {
    private readonly objects: ObjObject[] = [];

    private find(name: string): int {
        for (let i = 0; i < this.objects.length; i++) {
            if (this.objects[i].name == name) {
                return i;
            }
        }
        return -1;
    }

    // Adds a file's objects (byteSize bytes of text from data on, e.g. a BinaryFile's), or continues those met before.
    parse(data: Ref<u8>, byteSize: int) {
        const text = new ObjText(new ModelBytes(data, byteSize));
        let current: int = -1;
        while (text.nextLine()) {
            if (text.starts(LETTER_O, 0)) {
                const name = text.rest();
                current = this.find(name);
                if (current < 0) {
                    current = this.objects.length;
                    this.objects.push(new ObjObject(name + ""));
                }
            } else if (current >= 0) {
                this.readLine(text, this.objects[current]);
            }
        }
    }

    private readLine(text: ObjText, object: ObjObject) {
        if (text.starts(LETTER_V, LETTER_T)) {
            object.texCoords.push(text.number());
            object.texCoords.push(text.number());
        } else if (text.starts(LETTER_V, LETTER_N)) {
            for (let i = 0; i < 3; i++) {
                object.normals.push(text.number());
            }
        } else if (text.starts(LETTER_V, 0)) {
            for (let i = 0; i < 3; i++) {
                object.positions.push(text.number());
            }
        } else if (text.starts(LETTER_F, 0)) {
            const face: int[] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
            for (let corner = 0; corner < 3; corner++) {
                text.corner(face, corner);
            }
            // The sample's loader takes texture coordinates only with normals.
            const hasNormals = face[6] != 0 || face[7] != 0 || face[8] != 0;
            for (let i = 0; i < FACE; i++) {
                object.faces.push(hasNormals || i < 3 ? face[i] : 0);
            }
        }
    }

    // How many vertices buildMesh makes of an object.
    vertexCount(name: string): int {
        const found = this.find(name);
        return found < 0 ? 0 : this.objects[found].faces.length / 3;
    }

    // Adds the mesh of an object to vertices, its positions multiplied by scale: three vertices per triangle, 9 floats each,
    // position, normal and uv as float3s. Their count, -1 if the object is missing or names what it doesn't have.
    buildMesh(name: string, scale: number, vertices: f32[]): int {
        const found = this.find(name);
        if (found < 0) {
            return -1;
        }
        const object = this.objects[found];
        const factor = <f32>scale;
        const zero = <f32>0.0;
        const middle = <f32>0.5;
        const positions = object.positions;
        const normals = object.normals;
        const texCoords = object.texCoords;
        const count = object.faces.length / 3;
        for (let i = 0; i < count; i++) {
            // (Whole numbers: a face's corner.)
            const corner = i % 3;
            const face = i * 3 - corner * 3;
            const position = object.faces[face + corner] * 3 - 3;
            const texCoord = object.faces[face + corner + 3] * 2 - 2;
            const normal = object.faces[face + corner + 6] * 3 - 3;
            if (position < 0 || position >= positions.length || normal >= normals.length || texCoord >= texCoords.length) {
                return -1;
            }
            for (let k = 0; k < 3; k++) {
                vertices.push(positions[position + k] * factor);
            }
            for (let k = 0; k < 3; k++) {
                vertices.push(normal < 0 ? zero : normals[normal + k]);
            }
            for (let k = 0; k < 2; k++) {
                vertices.push(texCoord < 0 ? middle : texCoords[texCoord + k]);
            }
            vertices.push(zero);
        }
        return count;
    }
}
