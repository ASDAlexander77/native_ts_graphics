// A JSON text's values, each a number to ask for it by: 0 is the whole, -1 what isn't there, whose members aren't either. So
// what a file may leave out is read as what it has.
//
// Imported with `import { JsonTree } from "../../core/json_tree";` (from examples/<name>/) and listed in the example's sources
// (add_tslang_nri_example lists it itself).

// What kind a value is.
const OTHER: int = 0;
const NUMBER: int = 1;
const TEXT: int = 2;
const ARRAY: int = 3;
const OBJECT: int = 4;

@final
export class JsonTree {
    // A value's name in its object, and its own text or number; its members or elements are one after the other.
    private names: string[] = [];
    private texts: string[] = [];
    private numbers: number[] = [];
    private firsts: int[] = [];
    private sizes: int[] = [];
    private kinds: int[] = [];

    constructor(text: string) {
        const whole = JsonValue.parse(text);
        this.addValue("");
        this.fill(0, whole);
    }

    private addValue(name: string) {
        this.names.push(name + "");
        this.texts.push("");
        this.numbers.push(0.0);
        this.firsts.push(-1);
        this.sizes.push(0);
        this.kinds.push(OTHER);
    }

    private fill(node: int, value: JsonValue) {
        const kind = value.kind;
        if (kind == "number") {
            this.numbers[node] = value.asNumber();
            this.kinds[node] = NUMBER;
        } else if (kind == "boolean") {
            this.numbers[node] = value.asBoolean() ? 1.0 : 0.0;
        } else if (kind == "string") {
            this.texts[node] = value.asString() + "";
            this.kinds[node] = TEXT;
        } else if (kind == "array") {
            const first = this.names.length;
            const count = value.length;
            this.firsts[node] = first;
            this.sizes[node] = count;
            this.kinds[node] = ARRAY;
            for (let i = 0; i < count; i++) {
                this.addValue("");
            }
            for (let i = 0; i < count; i++) {
                this.fill(first + i, value.at(i));
            }
        } else if (kind == "object") {
            const first = this.names.length;
            const keys = value.keys();
            this.firsts[node] = first;
            this.sizes[node] = keys.length;
            this.kinds[node] = OBJECT;
            for (let i = 0; i < keys.length; i++) {
                this.addValue(keys[i]);
            }
            for (let i = 0; i < keys.length; i++) {
                this.fill(first + i, value.get(keys[i]));
            }
        }
    }

    // What it is; none of them for what isn't there.
    isNumber(node: int): boolean {
        return node >= 0 && this.kinds[node] == NUMBER;
    }

    isText(node: int): boolean {
        return node >= 0 && this.kinds[node] == TEXT;
    }

    isArray(node: int): boolean {
        return node >= 0 && this.kinds[node] == ARRAY;
    }

    isObject(node: int): boolean {
        return node >= 0 && this.kinds[node] == OBJECT;
    }

    // How many members or elements it has.
    size(node: int): int {
        return node < 0 ? 0 : this.sizes[node];
    }

    // An array's element, or an object's member by its place.
    at(node: int, place: int): int {
        return place >= 0 && place < this.size(node) ? this.firsts[node] + place : -1;
    }

    get(node: int, name: string): int {
        for (let i = 0; i < this.size(node); i++) {
            if (this.names[this.firsts[node] + i] == name) {
                return this.firsts[node] + i;
            }
        }
        return -1;
    }

    // A value's own number (a boolean's 1 or 0) or text.
    numberAt(node: int): number {
        return node < 0 ? 0.0 : this.numbers[node];
    }

    textAt(node: int): string {
        return node < 0 ? "" : this.texts[node] + "";
    }

    // A member's, or what it is when missing.
    number(node: int, name: string, missing: number): number {
        const member = this.get(node, name);
        return member < 0 ? missing : this.numbers[member];
    }

    text(node: int, name: string, missing: string): string {
        const member = this.get(node, name);
        return (member < 0 ? missing : this.texts[member]) + "";
    }

    // A whole number, as the places of other values are; -1 if it's missing.
    int(node: int, name: string): int {
        return <int>this.number(node, name, -1.0);
    }
}
