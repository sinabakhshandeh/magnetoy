import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  LineLoop,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Theme } from './theme';
import type { VectorDisplay } from './vector';

const TRAIL = 200;
const UP = new Vector3(0, 1, 0);

/**
 * Sensor frame (X, Y, Z with Z up, right-handed) -> three.js frame (Y up).
 * (x, y, z) -> (x, z, -y) is a proper rotation, so handedness is kept.
 */
const toScene = (x: number, y: number, z: number, out = new Vector3()) => out.set(x, z, -y);

/** An arrow made of a cylinder shaft and a cone head, pointing along +Y before rotation. */
class Arrow3D {
  readonly group = new Group();
  private shaft: Mesh;
  private head: Mesh;
  readonly material: MeshStandardMaterial;

  constructor(color: string, private readonly radius: number) {
    this.material = new MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.1 });
    this.shaft = new Mesh(new CylinderGeometry(radius, radius, 1, 20), this.material);
    this.head = new Mesh(new ConeGeometry(radius * 2.6, 1, 24), this.material);
    this.group.add(this.shaft, this.head);
  }

  /** Point from the origin to `v` (scene units). */
  set(v: Vector3): void {
    const len = v.length();
    this.group.visible = len > 1e-3;
    if (!this.group.visible) return;
    const headLen = Math.min(len * 0.45, this.radius * 7);
    const shaftLen = len - headLen;
    this.shaft.scale.set(1, Math.max(shaftLen, 1e-4), 1);
    this.shaft.position.y = shaftLen / 2;
    this.head.scale.set(1, headLen, 1);
    this.head.position.y = shaftLen + headLen / 2;
    this.group.quaternion.copy(new Quaternion().setFromUnitVectors(UP, v.clone().normalize()));
  }
}

function textSprite(text: string, color: string): Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.font = '600 40px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.fillText(text, 32, 34);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const s = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.setScalar(0.14);
  return s;
}

/**
 * Real 3D view (three.js): a model of the sensor board, the field vector |B| as a shaded arrow,
 * its Bx/By/Bz components, and a fading trail of recent field directions. Orbit with mouse/touch.
 */
export class Scene3D implements VectorDisplay {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(38, 1, 0.05, 100);
  private controls: OrbitControls;
  private bArrow: Arrow3D;
  private comps: Arrow3D[];
  private shadow: Line;
  private drop: Line;
  private ring: LineLoop;
  private axes: Mesh[] = [];
  private labels: Sprite[] = [];
  private trailGeo = new BufferGeometry();
  private trailMat = new LineBasicMaterial({ vertexColors: true, transparent: true });
  private trail: [number, number, number][] = [];
  private scale = 1;
  private dirty = true;
  private fitted = false;
  private theme: Theme;
  private readonly scaleEl: HTMLElement;

  constructor(private readonly host: HTMLElement, theme: Theme) {
    this.theme = theme;
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    host.append(this.renderer.domElement);
    this.scaleEl = document.createElement('div');
    this.scaleEl.className = 'scene-note';
    host.append(this.scaleEl);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 8;
    this.controls.addEventListener('change', () => (this.dirty = true));

    this.scene.add(new HemisphereLight(0xffffff, 0x404040, 1.6));
    const sun = new DirectionalLight(0xffffff, 1.8);
    sun.position.set(2, 5, 3);
    this.scene.add(sun);

    this.scene.add(this.buildBoard());

    // reference ring in the chip plane: radius 1 = current scale
    const ringPts: number[] = [];
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      ringPts.push(Math.cos(a), 0.001, Math.sin(a));
    }
    this.ring = new LineLoop(
      new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(ringPts), 3)),
      new LineBasicMaterial({ transparent: true, opacity: 0.6 }),
    );
    this.scene.add(this.ring);

    // thin sensor axes + labels
    const axisGeo = new CylinderGeometry(0.004, 0.004, 2.4, 8);
    const dirs = [toScene(1, 0, 0), toScene(0, 1, 0), toScene(0, 0, 1)];
    dirs.forEach((d, i) => {
      const m = new Mesh(axisGeo, new MeshStandardMaterial({ transparent: true, opacity: 0.55 }));
      m.quaternion.setFromUnitVectors(UP, d);
      this.axes.push(m);
      this.scene.add(m);
      const label = textSprite('XYZ'[i], '#888');
      label.position.copy(d).multiplyScalar(1.3);
      this.labels.push(label);
      this.scene.add(label);
    });

    // field vector + components
    this.bArrow = new Arrow3D('#fff', 0.03);
    this.comps = [0, 1, 2].map(() => new Arrow3D('#fff', 0.011));
    this.scene.add(this.bArrow.group, ...this.comps.map((c) => c.group));

    // dashed projection: origin -> shadow on chip plane -> tip
    const dashed = () =>
      new Line(
        new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(6), 3)),
        new LineDashedMaterial({ dashSize: 0.04, gapSize: 0.03, transparent: true, opacity: 0.8 }),
      );
    this.shadow = dashed();
    this.drop = dashed();
    this.scene.add(this.shadow, this.drop);

    // trail
    this.trailGeo.setAttribute('position', new BufferAttribute(new Float32Array(TRAIL * 3), 3));
    this.trailGeo.setAttribute('color', new BufferAttribute(new Float32Array(TRAIL * 4), 4));
    this.trailGeo.setDrawRange(0, 0);
    this.scene.add(new Line(this.trailGeo, this.trailMat));

    this.setTheme(theme);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  /** A stylised Magnetic Sensor 2GO: PCB, TLE493D chip (TSOP6) at the origin, USB connector. */
  private buildBoard(): Group {
    const g = new Group();
    const pcb = new Mesh(
      new BoxGeometry(1.9, 0.05, 0.62),
      new MeshStandardMaterial({ color: 0x1d5c3c, roughness: 0.8, transparent: true, opacity: 0.8 }),
    );
    pcb.position.set(-0.55, -0.045, 0);
    const chip = new Mesh(
      new BoxGeometry(0.16, 0.04, 0.12),
      new MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.6 }),
    );
    const pinMat = new MeshStandardMaterial({ color: 0xc8c8c8, metalness: 0.8, roughness: 0.3 });
    for (let i = 0; i < 3; i++)
      for (const side of [-1, 1]) {
        const pin = new Mesh(new BoxGeometry(0.02, 0.012, 0.05), pinMat);
        pin.position.set(-0.05 + i * 0.05, -0.014, side * 0.08);
        g.add(pin);
      }
    const dot = new Mesh(new CylinderGeometry(0.01, 0.01, 0.002, 12), new MeshStandardMaterial({ color: 0xdddddd }));
    dot.position.set(-0.055, 0.021, 0.035); // pin-1 marker
    const usb = new Mesh(new BoxGeometry(0.22, 0.09, 0.28), pinMat);
    usb.position.set(-1.43, 0.025, 0);
    const mcu = new Mesh(new BoxGeometry(0.3, 0.04, 0.3), chip.material);
    mcu.position.set(-0.85, 0, 0);
    g.add(pcb, chip, dot, usb, mcu);
    return g;
  }

  setTheme(t: Theme): void {
    this.theme = t;
    this.bArrow.material.color.set(t.s[3]);
    this.comps.forEach((c, i) => c.material.color.set(t.s[i]));
    this.axes.forEach((a) => (a.material as MeshStandardMaterial).color.set(t.text2));
    (this.ring.material as LineBasicMaterial).color.set(t.grid);
    for (const l of [this.shadow, this.drop]) (l.material as LineDashedMaterial).color.set(t.text2);
    this.labels.forEach((l, i) => {
      l.material.map?.dispose();
      l.material.map = textSprite('XYZ'[i], t.text).material.map;
    });
    this.writeTrail();
    this.dirty = true;
  }

  push(x: number, y: number, z: number): void {
    this.trail.push([x, y, z]);
    if (this.trail.length > TRAIL) this.trail.shift();
    this.dirty = true;
  }

  clear(): void {
    this.trail = [];
    this.dirty = true;
  }

  resetView(): void {
    this.controls.target.set(0, 0, 0);
    this.fit();
  }

  /** Place the camera so a sphere of radius ~1.35 (ring + labels) fills the view, whatever the aspect. */
  private fit(): void {
    const vfov = (this.camera.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const dist = 1.35 / Math.sin(Math.min(vfov, hfov) / 2);
    this.camera.position.copy(new Vector3(0.62, 0.5, 0.6).normalize().multiplyScalar(dist));
    this.camera.lookAt(0, 0, 0);
    this.dirty = true;
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.fitted) {
      this.fitted = true;
      this.fit();
    }
    this.dirty = true;
  }

  private writeTrail(): void {
    const pos = this.trailGeo.getAttribute('position') as BufferAttribute;
    const col = this.trailGeo.getAttribute('color') as BufferAttribute;
    const c = new Color(this.theme.text2);
    const v = new Vector3();
    const n = this.trail.length;
    for (let i = 0; i < n; i++) {
      const [x, y, z] = this.trail[i];
      toScene(x / this.scale, y / this.scale, z / this.scale, v);
      pos.setXYZ(i, v.x, v.y, v.z);
      col.setXYZW(i, c.r, c.g, c.b, (i / n) * 0.8);
    }
    pos.needsUpdate = col.needsUpdate = true;
    this.trailGeo.setDrawRange(0, n);
    this.trailGeo.computeBoundingSphere();
  }

  private setLine(l: Line, a: Vector3, b: Vector3): void {
    const p = l.geometry.getAttribute('position') as BufferAttribute;
    p.setXYZ(0, a.x, a.y, a.z);
    p.setXYZ(1, b.x, b.y, b.z);
    p.needsUpdate = true;
    l.geometry.computeBoundingSphere();
    l.computeLineDistances();
  }

  draw(): void {
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;

    // auto scale: ring = largest |B| in the trail (eased so it doesn't jump), at least 1 mT
    let target = 1;
    for (const [x, y, z] of this.trail) target = Math.max(target, Math.hypot(x, y, z) * 1.1);
    this.scale += (target - this.scale) * (target > this.scale ? 1 : 0.05);
    if (Math.abs(target - this.scale) < 0.01) this.scale = target;
    this.scaleEl.textContent = `ring = ${this.scale.toFixed(1)} mT · drag to orbit, scroll to zoom`;

    const n = this.trail.length;
    const has = n > 0;
    for (const o of [this.bArrow.group, this.shadow, this.drop, ...this.comps.map((c) => c.group)]) o.visible = has;
    if (has) {
      const [x, y, z] = this.trail[n - 1];
      const s = this.scale;
      const tip = toScene(x / s, y / s, z / s);
      const flat = toScene(x / s, y / s, 0);
      const origin = new Vector3();
      this.bArrow.set(tip);
      this.comps[0].set(toScene(x / s, 0, 0));
      this.comps[1].set(toScene(0, y / s, 0));
      this.comps[2].set(toScene(0, 0, z / s));
      this.setLine(this.shadow, origin, flat);
      this.setLine(this.drop, flat, tip);
      this.writeTrail();
    }
    this.renderer.render(this.scene, this.camera);
    if (this.scale !== target) this.dirty = true; // keep easing
  }
}
