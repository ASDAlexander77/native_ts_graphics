// A character's hair as strands: those its cards were made from, or, of an export that has them, the editor's own.
//
// Imported with `import { HairSample } from "./hair_sample";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { CharacterMesh, COLOR, FLOATS, TEX_COORD } from "./character_mesh";
import { clamp } from "./drawn_surface";
import { STATIONS } from "./hair_clusters";

// The vertices of a strand of the editor's: a ribbon, two of them a station.
const RIBBON: int = 2 * STATIONS;

// A grid of vertices, two or three wide, of rows from the root to the tip, its texture coordinate v the way along it.
@final
class Card {
    first: int = 0;
    columns: int = 0;
    rows: int = 0;
    width = 0.0;
}

function fraction(x: number): number {
    return x - Math.floor(x);
}

@final
export class HairSample {
    // STATIONS points and linear colors a strand, from the root to the tip, 3 floats each; and by strand its card.
    points: f32[] = [];
    colors: f32[] = [];
    cards: int[] = [];
    // Of the editor's own strands: half their width at the root in the file's units (0: cards), how many of them there are for
    // one of these, and their joint in the draw's skin.
    ribbonRadius = 0.0;
    ribbonShare = 1.0;
    ribbonJoint: int = 0;

    // Of a draw, its base color and whether it is strands, limit at most; none if it isn't such hair. Curved strands go through
    // the cards' rows without their corners.
    constructor(mesh: CharacterMesh, tone: number[], isRibbons: boolean, limit: int, curved: boolean) {
        if (mesh.indices.length < 3) {
            return;
        }
        if (isRibbons) {
            this.takeRibbons(mesh, tone, limit);
        } else {
            this.takeCards(mesh, tone, limit, curved);
        }
    }

    // As Humanoit's src/studio/game-hair.js has them. Where there are more than limit, some evenly among them.
    private takeRibbons(mesh: CharacterMesh, tone: number[], limit: int) {
        if (mesh.vertexCount % RIBBON != 0 || limit < 1) {
            return;
        }
        for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
            const a = mesh.indices[i];
            const b = mesh.indices[i + 1];
            const c = mesh.indices[i + 2];
            if (a - a % RIBBON != b - b % RIBBON || a - a % RIBBON != c - c % RIBBON) {
                return;
            }
        }
        const count: int = mesh.vertexCount / RIBBON;
        const kept: int = count < limit ? count : limit;
        const f = mesh.floats;
        let width = 0.0;
        for (let i = 0; i < kept; i++) {
            const strand: int = <int>Math.floor(1.0 * i * count / kept);
            const first = strand * RIBBON * FLOATS;
            width += this.distance(f, first, first + FLOATS);
            for (let j = 0; j < STATIONS; j++) {
                const left = first + 2 * j * FLOATS;
                for (let k = 0; k < 3; k++) {
                    this.points.push(0.5 * (f[left + k] + f[left + FLOATS + k]));
                    this.colors.push(tone[k] * f[left + COLOR + k]);
                }
            }
            this.cards.push(0);
        }
        this.ribbonRadius = 0.5 * width / kept;
        this.ribbonShare = 1.0 * count / kept;
        this.ribbonJoint = mesh.joints[0];
    }

    // In single precision, as all that decides how many strands a card has: cards of the same width are often at the edge of one
    // more, and one more changes what the cards after it get by chance.
    private distance(f: f32[], a: int, b: int): number {
        const x = Math.fround(f[a] - f[b]);
        const y = Math.fround(f[a + 1] - f[b + 1]);
        const z = Math.fround(f[a + 2] - f[b + 2]);
        const across = Math.fround(Math.fround(x * x) + Math.fround(y * y));
        return Math.fround(Math.sqrt(Math.fround(across + Math.fround(z * z))));
    }

    // Wide cards have more strands.
    private takeCards(mesh: CharacterMesh, tone: number[], limit: int, curved: boolean) {
        // A card's vertices follow each other: one ends where no triangle goes on.
        const reaches: int[] = [];
        for (let i = 0; i < mesh.vertexCount; i++) {
            reaches.push(i);
        }
        let begin: int = mesh.vertexCount;
        for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
            const a = mesh.indices[i];
            const b = mesh.indices[i + 1];
            const c = mesh.indices[i + 2];
            const ab: int = a < b ? a : b;
            const least: int = ab < c ? ab : c;
            for (let k = i; k < i + 3; k++) {
                reaches[least] = mesh.indices[k] > reaches[least] ? mesh.indices[k] : reaches[least];
            }
            begin = least < begin ? least : begin;
        }
        const f = mesh.floats;
        const found: Card[] = [];
        let widths = 0.0;
        let next: int = begin;
        while (next < mesh.vertexCount) {
            const first = next;
            let last = first;
            for (let k = first; k <= last; k++) {
                last = reaches[k] > last ? reaches[k] : last;
            }
            next = last + 1;
            const count = next - first;
            const v = first * FLOATS + TEX_COORD + 1;
            let columns: int = 1;
            while (columns < count && Math.abs(f[v + columns * FLOATS] - f[v]) < 1.0e-6) {
                columns++;
            }
            if ((columns != 2 && columns != 3) || count % columns != 0 || count / columns < 2) {
                continue;
            }
            const card = new Card();
            card.first = first;
            card.columns = columns;
            card.rows = count / columns;
            for (let row = 0; row < card.rows; row++) {
                const left = (first + row * columns) * FLOATS;
                const width = this.distance(f, left, left + (columns - 1) * FLOATS);
                card.width = width > card.width ? width : card.width;
            }
            // The narrow ones, as a fringe's, have more hair to them than that when it shows as single hairs.
            card.width = curved ? Math.fround(Math.sqrt(card.width)) : card.width;
            widths = Math.fround(widths + card.width);
            found.push(card);
        }
        if (found.length == 0 || found.length * 2 > limit || widths <= 0.0) {
            return;
        }
        const share = Math.fround((limit - found.length * 2) / widths);
        for (let i = 0; i < found.length; i++) {
            const strands: int = 2 + <int>Math.floor(Math.fround(found[i].width * share));
            for (let strand = 0; strand < strands; strand++) {
                this.addStrand(f, found[i], (strand + 0.5) / strands, tone, curved);
                this.cards.push(i);
            }
        }
    }

    // A strand of a card, across from 0 to 1.
    private addStrand(f: f32[], card: Card, across: number, tone: number[], curved: boolean) {
        const columns = card.columns;
        const rows = card.rows;
        const span = across * (columns - 1.0);
        const column: int = span < columns - 2.0 ? <int>Math.floor(span) : columns - 2;
        const side = span - column;
        const line = columns * FLOATS;
        // The v of the card's first row, and the first floats of the two columns the strand is between.
        const way = card.first * FLOATS + TEX_COORD + 1;
        const base = (card.first + column) * FLOATS;
        const from: number = f[way];
        const index = this.cards.length % 4096;
        // A curved strand is a hair: they don't all end where the card does, whose texture fades out there.
        const reach = curved ? 1.0 - 0.2 * fraction(index * 0.754878) : 1.0;
        const length = (f[way + (rows - 1) * line] - from) * reach;
        // Neighbors that are cut up at the same places show it where locks cross.
        const shift = curved ? 0.8 * (fraction(index * 0.618034) - 0.5) : 0.0;
        let row: int = 0;
        for (let i = 0; i < STATIONS; i++) {
            const at = from + length * (i > 0 && i < STATIONS - 1 ? i + shift : i) / (STATIONS - 1.0);
            while (row + 2 < rows && (f[way + (row + 1) * line] - at) * length < 0.0) {
                row++;
            }
            const start: number = f[way + row * line];
            const step: number = f[way + (row + 1) * line] - start;
            const t = step != 0.0 ? clamp((at - start) / step, 0.0, 1.0) : 0.0;
            const v = base + row * line;
            for (let k = 0; k < 3; k++) {
                if (curved) {
                    // Catmull and Rom's, by how far apart the rows are.
                    const t2 = t * t;
                    const t3 = t2 * t;
                    this.points.push((2.0 * t3 - 3.0 * t2 + 1.0) * this.beside(f, v + k, side)
                        + (t3 - 2.0 * t2 + t) * step * this.slope(f, base + k, way, line, side, row, rows)
                        + (3.0 * t2 - 2.0 * t3) * this.beside(f, v + line + k, side)
                        + (t3 - t2) * step * this.slope(f, base + k, way, line, side, row + 1, rows));
                } else {
                    this.points.push((1.0 - t) * this.beside(f, v + k, side) + t * this.beside(f, v + line + k, side));
                }
                const color = v + COLOR + k;
                this.colors.push(tone[k] * ((1.0 - t) * this.beside(f, color, side) + t * this.beside(f, color + line, side)));
            }
        }
    }

    // A value between a vertex and the next one of its row.
    private beside(f: f32[], at: int, side: number): number {
        const a: number = f[at];
        return a + side * (f[at + FLOATS] - a);
    }

    // How much a value (at in the first row) changes with v around a row.
    private slope(f: f32[], at: int, way: int, line: int, side: number, row: int, rows: int): number {
        const a: int = row > 0 ? row - 1 : 0;
        const b: int = row + 1 < rows ? row + 1 : rows - 1;
        const step: number = f[way + b * line] - f[way + a * line];
        return step != 0.0 ? (this.beside(f, at + b * line, side) - this.beside(f, at + a * line, side)) / step : 0.0;
    }
}
