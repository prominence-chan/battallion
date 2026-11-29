// The void field: what fills the ladder above Pantheon, where there are no teams
// left to pass. A low-contrast telemetry readout drawn on one canvas behind the
// rows: contour lines of a slowly shifting rating terrain, a field of rung ticks
// at three depths that drift upward past you and stretch into streaks when the
// climb is fast, and a faint scanline that sweeps the screen. It tiles forever
// and only ever draws inside the void (above Pantheon's row, wherever that is on
// screen), fading out at the edge and under the ladder's own column.
//
// The World hands it one number set per frame (update); the field runs its own
// animation loop only while the void is on screen, throttled when nothing moves,
// and draws a single still frame (no drift, no streaks) under reduced motion.

export interface FieldState {
  /** screen y of the void's lower edge (the top of Pantheon's row) */
  edge: number;
  /** camera offset in px: grows as you climb */
  off: number;
  /** 0 below Pantheon, 1 once your row is above it */
  inVoid: number;
  /** px per ladder slot */
  P: number;
}

interface Tick {
  x: number; // 0..1 of the width
  y: number; // 0..1 of the tile
  z: number; // depth: parallax, brightness and streak length
  w: number; // dash width, px
  hue: 0 | 1 | 2; // ink, you-blue, a rare gold
}

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const FADE = 90; // px over which the field fades out above the void's edge
const IDLE_MS = 50; // ~20 fps when only the drift is moving

/** small deterministic PRNG so the field looks the same every visit */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class VoidField {
  readonly el: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private s: FieldState = { edge: -1, off: 0, inVoid: 0, P: 36 };
  private ticks: Tick[] = [];
  private W = 0;
  private H = 0;
  private dpr = 1;
  private raf = 0;
  private lastDraw = 0;
  private lastOff = 0;
  private vel = 0; // px/ms, smoothed
  private dirty = true;
  private blank = true;
  private t0 = performance.now();

  constructor() {
    this.el = document.createElement('canvas');
    this.el.className = 'field';
    this.el.setAttribute('aria-hidden', 'true');
    this.ctx = this.el.getContext('2d');
    const r = rng(4481);
    for (let i = 0; i < 96; i++) {
      const z = i < 40 ? 0.3 : i < 76 ? 0.6 : 1;
      const h = r();
      this.ticks.push({ x: r(), y: r(), z: z + r() * 0.15, w: 3 + r() * (z > 0.9 ? 22 : 12), hue: h < 0.04 ? 2 : h < 0.3 ? 1 : 0 });
    }
    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => this.kick());
    this.resize();
  }

  private resize() {
    this.W = window.innerWidth;
    this.H = window.innerHeight;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.el.width = Math.round(this.W * this.dpr);
    this.el.height = Math.round(this.H * this.dpr);
    this.blank = true;
    this.dirty = true;
    this.kick();
  }

  update(s: FieldState) {
    const s0 = this.s;
    if (s.edge !== s0.edge || s.off !== s0.off || s.inVoid !== s0.inVoid || s.P !== s0.P) {
      this.s = s;
      this.dirty = true;
      this.kick();
    }
  }

  private get visible() {
    return this.s.edge > 0 && document.visibilityState === 'visible' && !!this.ctx;
  }

  private kick() {
    if (this.raf) return;
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private loop(now: number) {
    this.raf = 0;
    if (!this.visible) {
      if (!this.blank) this.clear();
      return;
    }
    const still = reduced();
    const dt = Math.max(1, now - this.lastDraw);
    const moving = this.dirty || Math.abs(this.vel) > 0.002;
    if (still) {
      if (this.dirty) this.draw(0, 0);
      this.dirty = false;
      this.lastDraw = now;
      return; // nothing drifts: the next update wakes us
    }
    if (dt > 250) this.lastOff = this.s.off; // waking up: a jump since then isn't speed
    if (moving || dt >= IDLE_MS) {
      const v = (this.s.off - this.lastOff) / dt;
      this.lastOff = this.s.off;
      // ease toward the camera's speed so a streak grows and fades instead of popping
      this.vel += (Math.abs(v) < 12 ? v : 0) * 0.35 - this.vel * 0.35;
      this.draw(now - this.t0, this.vel);
      this.dirty = false;
      this.lastDraw = now;
    }
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private clear() {
    const c = this.ctx!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.el.width, this.el.height);
    this.blank = true;
  }

  private draw(t: number, vel: number) {
    const c = this.ctx!;
    const { W, H } = this;
    const { off, inVoid, P } = this.s;
    const edge = Math.min(this.s.edge, H + FADE);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.el.width, this.el.height);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.blank = false;
    const k = 0.6 + 0.4 * inVoid; // a little brighter once you're up here
    const bottom = edge + 4;

    // 1. terrain: contour lines of a slow, drifting rating surface (every fourth one an index line)
    const z1 = 0.55;
    const gap = Math.max(34, P * 1.15);
    const base = off * z1;
    const k0 = Math.floor((-60 - base) / gap);
    const k1 = Math.ceil((bottom + 60 - base) / gap);
    const step = W > 900 ? 28 : 18;
    c.lineWidth = 1;
    for (let i = k0; i <= k1; i++) {
      const y0 = i * gap + base;
      const index = ((i % 4) + 4) % 4 === 0;
      c.strokeStyle = `rgba(141, 180, 255, ${(index ? 0.085 : 0.045) * k})`;
      c.beginPath();
      for (let x = -step; x <= W + step; x += step) {
        const u = x / W;
        const y =
          y0 +
          13 * Math.sin(u * 5.1 + i * 1.7 + t * 0.00011) +
          7 * Math.sin(u * 11.3 - i * 0.9 - t * 0.00017) +
          3 * Math.sin(u * 23.7 + i * 2.3);
        if (x === -step) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.stroke();
    }

    // 2. rung ticks at three depths: they drift down past you (you keep rising) and streak when the climb is fast
    const tile = H + 260;
    const drift = t * 0.012;
    const streak = Math.min(1, Math.abs(vel) / 0.35);
    for (const d of this.ticks) {
      const y = ((((d.y * tile + (off + drift) * d.z) % tile) + tile) % tile) - 130;
      if (y > bottom + 20) continue;
      const x = d.x * W;
      const a = (0.07 + 0.15 * d.z) * k;
      const col = d.hue === 2 ? '242, 209, 134' : d.hue === 1 ? '141, 180, 255' : '190, 204, 224';
      c.fillStyle = `rgba(${col}, ${a})`;
      c.fillRect(x, y, d.w, 1);
      if (streak > 0.02) {
        // a trail above the tick (rows fall past you on the way up)
        const L = Math.min(190, Math.abs(vel) * d.z * 240);
        const g = c.createLinearGradient(0, y - Math.sign(vel) * L, 0, y);
        g.addColorStop(0, `rgba(${col}, 0)`);
        g.addColorStop(1, `rgba(${col}, ${a * 0.9 * streak})`);
        c.fillStyle = g;
        c.fillRect(x + d.w / 2 - 0.5, vel > 0 ? y - L : y, 1, L);
      }
    }

    // 3. a scanline that sweeps up the screen every few seconds
    const sweep = 7000;
    const sy = H + 120 - ((t % sweep) / sweep) * (H + 360);
    const sg = c.createLinearGradient(0, sy - 70, 0, sy + 70);
    sg.addColorStop(0, 'rgba(141, 180, 255, 0)');
    sg.addColorStop(0.5, `rgba(141, 180, 255, ${0.028 * k})`);
    sg.addColorStop(1, 'rgba(141, 180, 255, 0)');
    c.fillStyle = sg;
    c.fillRect(0, sy - 70, W, 140);

    // masks: quieter under the ladder's column, gone below the void's edge
    c.globalCompositeOperation = 'destination-out';
    const col = Math.min(760, W - 24);
    const cx = W / 2;
    const hg = c.createLinearGradient(cx - col / 2 - 80, 0, cx + col / 2 + 80, 0);
    hg.addColorStop(0, 'rgba(0,0,0,0)');
    hg.addColorStop(0.18, 'rgba(0,0,0,0.6)');
    hg.addColorStop(0.82, 'rgba(0,0,0,0.6)');
    hg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = hg;
    c.fillRect(0, 0, W, Math.max(0, edge));
    const vg = c.createLinearGradient(0, edge - FADE, 0, edge);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,1)');
    c.fillStyle = vg;
    c.fillRect(0, edge - FADE, W, FADE);
    if (edge < H) c.fillRect(0, edge, W, H - edge);
    c.globalCompositeOperation = 'source-over';
  }
}
