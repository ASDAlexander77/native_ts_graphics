// The Golden Line in VR: an eye's view as OpenXR gives it (XrView: a pose and four angles), and the head's
// pose carried into the world. -vr takes its views from the headset (core/nri/nri_openxr.cpp's Nri_XrViews),
// -vrSim makes them up; both turn them into an eye's Globals through the example's setEyeView.
//
// Conventions are OpenXR's: right-handed, +y up, the view looking down -z; an orientation is a unit
// quaternion (x, y, z, w); angles in radians, left and down negative.
//
// Imported with `import { ... } from "./golden_line_nri_vr_eyes";` (from examples/golden_line_nri_vr/).

/** One eye's view: where it is, which way it faces, and the four angles of its frustum. */
@final
export class EyeView {
    px = 0.0;
    py = 0.0;
    pz = 0.0;
    qx = 0.0;
    qy = 0.0;
    qz = 0.0;
    qw = 1.0;
    angleLeft = 0.0;
    angleRight = 0.0;
    angleUp = 0.0;
    angleDown = 0.0;

    /** From 10 floats (position 3, orientation 4, ... ) and the angles L R U D: Nri_XrViews' layout. */
    static fromFloats(f: number[], at: int): EyeView {
        const v = new EyeView();
        v.px = f[at];
        v.py = f[at + 1];
        v.pz = f[at + 2];
        v.qx = f[at + 3];
        v.qy = f[at + 4];
        v.qz = f[at + 5];
        v.qw = f[at + 6];
        v.angleLeft = f[at + 7];
        v.angleRight = f[at + 8];
        v.angleUp = f[at + 9];
        v.angleDown = f[at + 10];
        return v;
    }

    orientation(): number[] {
        return [this.qx, this.qy, this.qz, this.qw];
    }
}

/** Where the head was when the view was last recentred: its centre (between the eyes) and its yaw. */
@final
export class Recentre {
    done = false;
    cx = 0.0;
    cy = 0.0;
    cz = 0.0;
    yaw = 0.0;

    /** From the head's two views (the midpoint of their positions, the yaw of the first one's forward). */
    set(left: EyeView, right: EyeView) {
        this.cx = (left.px + right.px) * 0.5;
        this.cy = (left.py + right.py) * 0.5;
        this.cz = (left.pz + right.pz) * 0.5;
        this.yaw = quatYaw(left.orientation());
        this.done = true;
    }

    /**
     * Turns the view by angle (radians, positive to the left) about the head, which stays where it is: the yaw
     * recentred by that much less, and the centre moved so that the head's place from it comes out the same.
     */
    turn(left: EyeView, right: EyeView, angle: number) {
        const hx = (left.px + right.px) * 0.5;
        const hz = (left.pz + right.pz) * 0.5;
        const from = quatRotate(quatYawOf(-this.yaw), [hx - this.cx, 0.0, hz - this.cz]);
        this.yaw -= angle;
        const back = quatRotate(quatYawOf(this.yaw), from);
        this.cx = hx - back[0];
        this.cz = hz - back[2];
    }
}

/** q * r (Hamilton product, x y z w). */
export function quatMul(a: number[], b: number[]): number[] {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

/** v turned by the unit quaternion q. */
export function quatRotate(q: number[], v: number[]): number[] {
    // v + 2 w (q x v) + 2 q x (q x v)
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const tx = 2.0 * (qy * v[2] - qz * v[1]);
    const ty = 2.0 * (qz * v[0] - qx * v[2]);
    const tz = 2.0 * (qx * v[1] - qy * v[0]);
    return [
        v[0] + qw * tx + (qy * tz - qz * ty),
        v[1] + qw * ty + (qz * tx - qx * tz),
        v[2] + qw * tz + (qx * ty - qy * tx),
    ];
}

/** The turn about +y by yaw (radians; positive turns -z toward -x: to the left). */
export function quatYawOf(yaw: number): number[] {
    return [0.0, Math.sin(yaw * 0.5), 0.0, Math.cos(yaw * 0.5)];
}

/** The turn about +x by pitch (radians; positive lifts -z toward +y: looking up). */
export function quatPitchOf(pitch: number): number[] {
    return [Math.sin(pitch * 0.5), 0.0, 0.0, Math.cos(pitch * 0.5)];
}

/** The yaw of q's forward (-z) seen from above: quatYawOf(that) faces the same way, level. */
export function quatYaw(q: number[]): number {
    const f = quatRotate(q, [0.0, 0.0, -1.0]);
    return Math.atan2(-f[0], -f[2]);
}

/**
 * The orientation whose x, y and z axes are right, up and back (-forward): unit and at right angles. The
 * matrix-to-quaternion conversion, its largest term first.
 */
export function quatFromBasis(right: number[], up: number[], forward: number[]): number[] {
    const m00 = right[0], m10 = right[1], m20 = right[2];
    const m01 = up[0], m11 = up[1], m21 = up[2];
    const m02 = -forward[0], m12 = -forward[1], m22 = -forward[2];
    const trace = m00 + m11 + m22;
    if (trace > 0.0) {
        const s = Math.sqrt(trace + 1.0) * 2.0;
        return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
    }
    if (m00 > m11 && m00 > m22) {
        const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2.0;
        return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
    }
    if (m11 > m22) {
        const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2.0;
        return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
    }
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2.0;
    return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
}

/**
 * A head-space view (the headset's, in its reference space) carried into the world: recentred (the head's
 * centre and yaw at the recentre become the anchor's origin and heading), then placed at anchorPos turned by
 * anchorQ. Without a recentre the view is taken as already relative to the anchor.
 */
export function composeView(anchorPos: number[], anchorQ: number[], head: EyeView, recentre: Recentre | null): EyeView {
    let p = [head.px, head.py, head.pz];
    let q = head.orientation();
    if (recentre && recentre.done) {
        const back = quatYawOf(-recentre.yaw);
        p = quatRotate(back, [p[0] - recentre.cx, p[1] - recentre.cy, p[2] - recentre.cz]);
        q = quatMul(back, q);
    }
    const wp = quatRotate(anchorQ, p);
    const wq = quatMul(anchorQ, q);
    const out = new EyeView();
    out.px = anchorPos[0] + wp[0];
    out.py = anchorPos[1] + wp[1];
    out.pz = anchorPos[2] + wp[2];
    out.qx = wq[0];
    out.qy = wq[1];
    out.qz = wq[2];
    out.qw = wq[3];
    out.angleLeft = head.angleLeft;
    out.angleRight = head.angleRight;
    out.angleUp = head.angleUp;
    out.angleDown = head.angleDown;
    return out;
}
