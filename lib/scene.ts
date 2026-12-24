// Draws one area in 3D on top of the map: buildings, flood water, drains, street gutters, marked spots and manholes.
// Building outlines and heights come from the data. Windows, waves and swirls are only for looks,
// and water is drawn WATER_SCALE times deeper than it is so that ankle-deep water can be seen from the air.
import { MercatorCoordinate, type CustomLayerInterface, type Map as MLMap } from "maplibre-gl";
import { cellLngLat, frame, type AreaMeta, type Buildings, type Streets } from "./area";

export const WATER_SCALE = 3;
const S = WATER_SCALE.toFixed(1);

const COMMON = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform mat4 uM; uniform vec3 uCam; uniform float uTime; uniform float uRain;
uniform sampler2D uA; uniform sampler2D uB; uniform sampler2D uSaved; uniform sampler2D uBlock; uniform float uMix; uniform float uSaveT; uniform ivec2 uGrid; uniform vec2 uHalf;
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
vec3 haze(vec3 c, vec3 p){ return mix(c, vec3(.875,.925,.955), smoothstep(1500.,5600.,distance(p,uCam))*.8); }
ivec2 cellAt(vec2 p){ return clamp(ivec2((p.x+uHalf.x)/(2.*uHalf.x)*float(uGrid.x),(uHalf.y-p.y)/(2.*uHalf.y)*float(uGrid.y)),ivec2(0),uGrid-1); }
float wet(float d){ return smoothstep(.03,.12,d); }
float level(ivec2 t){ return mix(texelFetch(uA,t,0).r,texelFetch(uB,t,0).r,uMix); }
float top(float d){ return max(d-.02,0.)*${S}+.12; }
`;

const BUILD_VS = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aNorm; layout(location=2) in vec2 aInfo; layout(location=3) in uint aCell; // dm | normal, seed | along wall, height
out vec3 vPos; out vec2 vNorm; out float vU; flat out float vH; flat out float vSeed; flat out float vPeak; flat out float vSaved;
void main(){ int c=int(aCell); ivec2 t=ivec2(c%uGrid.x,c/uGrid.x); vPeak=level(t); vSaved=texelFetch(uSaved,t,0).r;
  vPos=aPos*.1; vNorm=aNorm.xy; vSeed=aNorm.z; vU=aInfo.x*.1; vH=aInfo.y*.1; gl_Position=uM*vec4(vPos,1.); }`;
const BUILD_FS = COMMON + `
in vec3 vPos; in vec2 vNorm; in float vU; flat in float vH; flat in float vSeed; flat in float vPeak; flat in float vSaved; out vec4 o;
vec3 ramp(float d){ vec3 a=vec3(1.,.78,.36), b=vec3(1.,.55,.27), c=vec3(.93,.28,.18), e=vec3(.68,.08,.14);
  return d<.4?mix(a,b,d/.4):d<.8?mix(b,c,(d-.4)/.4):mix(c,e,clamp((d-.8)/.8,0.,1.)); }
void main(){
  bool roof=dot(vNorm,vNorm)<.01; float up=clamp(vPos.z/max(vH,1.),0.,1.);
  float sun=roof?1.:.70+.24*max(dot(vNorm,normalize(vec2(-.55,.83))),0.)+.08*max(dot(vNorm,vec2(.9,-.4)),0.);
  vec3 base=mix(vec3(.90,.885,.86),vec3(.985,.975,.955),vSeed); if(vSeed>.86) base=vec3(.93,.87,.79);
  float w=smoothstep(.03,.07,vPeak), s=vSaved*uSaveT*(1.-w);
  base=mix(base,ramp(vPeak),w*.94); base=mix(base,vec3(.33,.80,.55),s*.9);
  vec3 col=base*sun*(roof?1.:mix(.80,1.,smoothstep(0.,.6,up)));
  if(!roof){
    vec2 g=vec2(vU/2.8,vPos.z/3.1), f=fract(g), fw=fwidth(g); vec2 id=floor(g); float near=1.-smoothstep(.22,.6,max(fw.x,fw.y));
    vec2 e=max(fw,vec2(.02)); vec2 r=smoothstep(vec2(.24,.30)-e,vec2(.24,.30)+e,f)*(1.-smoothstep(vec2(.76,.78)-e,vec2(.76,.78)+e,f));
    float pane=r.x*r.y*step(id.y*3.1+2.6,vH)*near; col=mix(col,mix(vec3(.42,.56,.66),vec3(.66,.79,.87),hash(id+floor(vSeed*911.)))*sun,pane*.72);
  } else { vec2 e=vec2(.0); col*=.985+.03*hash(floor(vPos.xy*.4)); }
  o=vec4(haze(col,vPos),1.); }`;

const WATER_VS = COMMON + `
out vec3 vPos; out float vD; out float vEdge;
void main(){ ivec2 t=ivec2(gl_VertexID%uGrid.x,gl_VertexID/uGrid.x); float a=texelFetch(uA,t,0).r, b=texelFetch(uB,t,0).r; vD=mix(a,b,uMix); vEdge=mix(wet(a),wet(b),uMix);
  vec2 c=2.*uHalf/vec2(uGrid); vPos=vec3((float(t.x)+.5)*c.x-uHalf.x, uHalf.y-(float(t.y)+.5)*c.y, top(vD)); gl_Position=uM*vec4(vPos,1.); }`;
const WATER_FS = COMMON + `
in vec3 vPos; in float vD; in float vEdge; out vec4 o;
vec2 wave(vec2 p,float t){ vec2 g=vec2(0.); float a=.05,f=.16; vec2 d=vec2(.8,.6);
  for(int i=0;i<4;i++){ float x=dot(p,d)*f+t*(.9+float(i)*.35); g+=d*cos(x+sin(x*.5))*a; d=mat2(.36,.93,-.93,.36)*d; f*=1.75; a*=.8; } return g; }
void main(){
  if(vEdge<=.02) discard; float dist=distance(vPos,uCam), calm=1.-smoothstep(700.,3200.,dist);
  vec2 g=wave(vPos.xy,uTime)*mix(.35,1.,calm); float ring=0.;
  if(uRain>0.&&dist<2000.){ vec2 q=vPos.xy/8.; vec2 id=floor(q); float h=hash(id), t=fract(uTime*1.3+h); float r=length(fract(q)-.5-(.25*(vec2(h,hash(id+3.))-.5))); ring=(1.-smoothstep(0.,.05,abs(r-t*.42)))*(1.-t); }
  vec3 n=normalize(vec3(-g,1.)), v=normalize(uCam-vPos); float fres=.05+.95*pow(1.-max(dot(n,v),0.),4.);
  vec3 body=mix(vec3(.36,.72,.93),vec3(.05,.36,.74),smoothstep(.08,1.2,vD)); vec3 col=mix(body,vec3(.80,.91,.98),fres*.55);
  col+=vec3(1.)*min(pow(max(dot(n,normalize(normalize(vec3(-.45,.75,.62))+v)),0.),90.),1.)*.35*calm+vec3(.9)*ring*.35*uRain*calm;
  float shore=vEdge*(1.-smoothstep(.35,.95,vEdge)); col+=vec3(.35)*shore;
  float a=vEdge*mix(.70,.90,smoothstep(.1,.9,vD)); o=vec4(haze(col,vPos)*a,a); }`;

// drains and new nalas: a wide ribbon, coloured by how blocked it is, with water running along it when clean
const DRAIN_VS = COMMON + `
layout(location=0) in vec4 aPos; layout(location=1) in float aSeg; out vec3 vPos; out float vU; out float vS; flat out int vSeg;
void main(){ vPos=vec3(aPos.xy,1.+top(level(cellAt(aPos.xy)))); vU=aPos.z; vS=aPos.w; vSeg=int(aSeg); gl_Position=uM*vec4(vPos,1.); }`;
const DRAIN_FS = COMMON + `
in vec3 vPos; in float vU; in float vS; flat in int vSeg; uniform int uSel; uniform float uGrow; uniform float uGhost; out vec4 o;
void main(){ if(vSeg==-1&&vU>uGrow) discard; float b=vSeg<0?0.:texelFetch(uBlock,ivec2(vSeg,0),0).r, s=abs(vS);
  vec3 clean=vec3(.02,.62,.72), mid=vec3(.96,.62,.10), bad=vec3(.80,.10,.28); vec3 c=vSeg<0?vec3(.02,.60,.42):b<.5?mix(clean,mid,b/.5):mix(mid,bad,clamp((b-.5)/.35,0.,1.));
  float flow=pow(.5+.5*sin(vU*.09-uTime*4.5),5.)*(1.-clamp(b*1.3,0.,1.)); float junk=step(.60,hash(floor(vec2(vU,vS*9.)/3.)))*b*.45;
  float core=1.-smoothstep(.34,.42,s), rim=1.-smoothstep(.46,.56,s); float sel=vSeg>=0&&vSeg==uSel?.4+.3*sin(uTime*4.):0.;
  vec3 col=mix(vec3(1.),mix(c*(1.-junk),vec3(1.),flow*.65),core); float a=clamp(rim*.95+pow(max(1.-s,0.),2.)*sel,0.,1.)*uGhost; o=vec4(col*a,a); }`;

// street gutters: a thin line on both sides of every street, dashes run downhill, red where the street is under water
const GUTTER_VS = COMMON + `
layout(location=0) in vec4 aPos; out vec3 vPos; out float vU; out float vW; void main(){ float d=level(cellAt(aPos.xy)); vW=smoothstep(.12,.2,d); vPos=vec3(aPos.xy,.35+d*${S}); vU=aPos.z; gl_Position=uM*vec4(vPos,1.); }`;
const GUTTER_FS = COMMON + `
in vec3 vPos; in float vU; in float vW; out vec4 o;
void main(){ float dist=distance(vPos,uCam); float dash=smoothstep(.35,.5,fract(vU/16.-uTime*mix(.7,.0,vW))); dash=mix(dash,.75,smoothstep(900.,1700.,dist));
  float a=mix(.35,1.,dash)*(1.-smoothstep(1500.,3000.,dist)); vec3 c=mix(vec3(.05,.52,.80),vec3(.86,.16,.20),vW); o=vec4(c*a,a); }`;

// marked spots: a see-through fence that fades upwards
const FENCE_VS = COMMON + `
layout(location=0) in vec4 aPos; layout(location=1) in vec2 aInfo; out float vZ; out float vU; flat out float vState; flat out float vOn;
void main(){ vZ=aPos.z; vU=aPos.w; vState=aInfo.x; vOn=aInfo.y; gl_Position=uM*vec4(aPos.xy,aPos.z*mix(26.,60.,vOn)+.5,1.); }`;
const FENCE_FS = COMMON + `
in float vZ; in float vU; flat in float vState; flat in float vOn; out vec4 o;
void main(){ vec3 c=vState>.5?vec3(.05,.62,.40):vec3(.89,.24,.16); float a=pow(1.-vZ,1.6)*mix(.42,.75,vOn)+(1.-smoothstep(.0,.07,vZ))*.9; a*=mix(1.,.82+.18*sin(uTime*3.-vZ*8.),vOn); o=vec4(c*a,a); }`;

// manholes: a dark lid with water turning into it
const HOLE_VS = COMMON + `
layout(location=0) in vec4 aPos; layout(location=1) in float aBorn; out vec2 vQ; flat out float vAge; flat out float vD;
void main(){ float d=level(cellAt(aPos.xy)); vD=d; vQ=aPos.zw; vAge=uTime-aBorn; float r=15.*smoothstep(0.,.5,vAge); gl_Position=uM*vec4(aPos.xy+aPos.zw*r,top(d)+.5,1.); }`;
const HOLE_FS = COMMON + `
in vec2 vQ; flat in float vAge; flat in float vD; out vec4 o;
void main(){ float r=length(vQ); if(r>1.) discard; float a=atan(vQ.y,vQ.x); float on=.35+.65*wet(vD);
  float sw=pow(.5+.5*sin(a*3.+log(r+.05)*9.+uTime*5.),3.)*(1.-r)*on; float lid=1.-smoothstep(.24,.28,r), ring=smoothstep(.24,.28,r)*(1.-smoothstep(.33,.38,r));
  float bars=step(.5,fract(vQ.x*14.)); vec3 c=mix(vec3(1.),mix(vec3(.10,.16,.24),vec3(.34,.42,.50),bars),lid); float k=max(max(lid,ring),sw*.9); o=vec4(c*k,k); }`;

type Tex = "A" | "B" | "saved" | "block";
const TEX: Tex[] = ["A", "B", "saved", "block"];
type Mesh = { v: Float32Array; i: Uint32Array; stride: number; attrs: [number, number][] };
export type Fence = { ring: [number, number][]; done: boolean; on: boolean };

const ROAD_HALF = [9, 9, 8, 7, 6, 4, 4, 3, 3, 3]; // metres from the middle of the street to its gutter, by class

export function createScene(map: MLMap, meta: AreaMeta, b: Buildings, streets: Streets) {
  const [x0, y0, x1, y1] = meta.bounds; const { w, h } = meta; const F = frame(meta.bounds);
  const mid = MercatorCoordinate.fromLngLat([(x0 + x1) / 2, (y0 + y1) / 2]), unit = mid.meterInMercatorCoordinateUnits(); const half = F.local(x1, y1);

  // ---- buildings, packed in 20 bytes a corner
  let total = 0; for (let j = 0; j < b.n; j++) total += b.count[j]; const nV = total * 5; let bytes: ArrayBuffer | null = new ArrayBuffer(nV * 20);
  const i16 = new Int16Array(bytes), i8 = new Int8Array(bytes), u16 = new Uint16Array(bytes), u32 = new Uint32Array(bytes); let bi: Uint32Array | null = new Uint32Array(total * 9); let n = 0, ni = 0, at = 0;
  const put = (x: number, y: number, z: number, nx: number, ny: number, u: number, ht: number, c: number, seed: number) => { const o = n * 10; i16[o] = x; i16[o + 1] = y; i16[o + 2] = z; i8[o * 2 + 8] = nx * 127; i8[o * 2 + 9] = ny * 127; i8[o * 2 + 10] = seed * 127; u16[o + 6] = u; u16[o + 7] = ht; u32[n * 5 + 4] = c; return n++; };
  for (let j = 0; j < b.n; j++) {
    const k = b.count[j], pts: [number, number][] = []; for (let i = 0; i < k; i++) pts.push([b.pts[(at + i) * 2], b.pts[(at + i) * 2 + 1]]); at += k;
    let area = 0; for (let i = 0; i < k; i++) { const p = pts[i], q = pts[(i + 1) % k]; area += p[0] * q[1] - q[0] * p[1]; }
    const s = area > 0 ? 1 : -1, ht = b.height[j] * 2.5, c = b.cell[j], seed = (Math.sin(j * 12.9898) * 43758.5453 % 1 + 1) % 1; let u = 0;
    for (let i = 0; i < k; i++) {
      const p = pts[i], q = pts[(i + 1) % k], dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1, nx = s * dy / len, ny = -s * dx / len;
      const a = put(p[0], p[1], 0, nx, ny, u, ht, c, seed); put(q[0], q[1], 0, nx, ny, u + len, ht, c, seed); put(p[0], p[1], ht, nx, ny, u, ht, c, seed); put(q[0], q[1], ht, nx, ny, u + len, ht, c, seed);
      bi[ni++] = a; bi[ni++] = a + 1; bi[ni++] = a + 2; bi[ni++] = a + 1; bi[ni++] = a + 3; bi[ni++] = a + 2; u += len;
    }
    const top = n; for (const p of pts) put(p[0], p[1], ht, 0, 0, 0, ht, c, seed); for (const t of triangulate(pts, s)) bi[ni++] = top + t;
  }
  let wi: Uint32Array | null = new Uint32Array((w - 1) * (h - 1) * 6); let k6 = 0;
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const i = y * w + x; wi.set([i, i + 1, i + w, i + 1, i + w + 1, i + w], k6); k6 += 6; }
  const nWater = wi.length, nBuild = ni;

  /** A flat strip along a line. `extra` values are repeated on every corner. */
  const strip = (v: number[], ix: number[], p: [number, number][], shift: number, halfW: number, extra: number[], stride: number) => {
    let u = 0; for (let i = 0; i < p.length; i++) {
      const a = p[Math.max(0, i - 1)], c = p[Math.min(p.length - 1, i + 1)], len = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, nx = -(c[1] - a[1]) / len, ny = (c[0] - a[0]) / len;
      if (i) u += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); const base = v.length / stride;
      for (const side of [-1, 1]) v.push(p[i][0] + nx * (shift + side * halfW), p[i][1] + ny * (shift + side * halfW), u, side, ...extra);
      if (i) ix.push(base - 2, base - 1, base, base - 1, base + 1, base);
    } return u;
  };
  const drains = (): Mesh => { const v: number[] = [], i: number[] = []; for (const s of meta.segments) strip(v, i, s.coords.map(c => F.local(c[0], c[1])), 0, 15, [s.id], 5); return { v: new Float32Array(v), i: new Uint32Array(i), stride: 5, attrs: [[4, 0], [1, 4]] }; };
  const gutters = (): Mesh => {
    const v: number[] = [], i: number[] = [];
    for (const s of streets.parts) { const p: [number, number][] = []; for (let k = 6; k < s.length; k += 2) p.push([s[k] / 10, s[k + 1] / 10]); const o = ROAD_HALF[s[1]] ?? 3; strip(v, i, p, o, .9, [], 4); strip(v, i, p, -o, .9, [], 4); }
    return { v: new Float32Array(v), i: new Uint32Array(i), stride: 4, attrs: [[4, 0]] };
  };

  const zero = () => new Float32Array(w * h);
  const data: Record<Tex, Float32Array> = { A: zero(), B: zero(), saved: zero(), block: new Float32Array(512).fill(meta.baseBlockage ?? .85) };
  const dirty: Record<Tex, boolean> = { A: true, B: true, saved: true, block: true };
  const born = performance.now(); const clock = () => (performance.now() - born) / 1000;
  let on = false, rain = 0, rainTo = 0, mixAt = 0, mixMs = 1, savedAt = 0, growAt = 0, growLen = 1, sel = -1, last = 0, slow = 0, frames = 0;
  const mixNow = () => { const t = Math.min(1, (performance.now() - mixAt) / mixMs); return mixMs > 500 ? t * t * (3 - 2 * t) : t; };
  const pending: Record<string, Mesh | null> = {}; const counts: Record<string, number> = {};

  let gl: WebGL2RenderingContext; const prog: Record<string, { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }> = {};
  const vao: Record<string, WebGLVertexArrayObject> = {}, tex = {} as Record<Tex, WebGLTexture>, buffers: Record<string, WebGLBuffer[]> = {};
  const upload = (name: string, v: ArrayBufferView | null, i: Uint32Array, setup: () => void) => {
    if (vao[name]) { gl.deleteVertexArray(vao[name]); buffers[name].forEach(q => gl.deleteBuffer(q)); } buffers[name] = [];
    vao[name] = gl.createVertexArray()!; gl.bindVertexArray(vao[name]); if (v) { const q = gl.createBuffer()!; buffers[name].push(q); gl.bindBuffer(gl.ARRAY_BUFFER, q); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW); }
    setup(); const e = gl.createBuffer()!; buffers[name].push(e); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, e); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, i, gl.STATIC_DRAW); gl.bindVertexArray(null);
  };
  const flush = () => { for (const [name, m] of Object.entries(pending)) if (m) { counts[name] = m.i.length; if (m.i.length) upload(name, m.v, m.i, () => m.attrs.forEach(([size, off], a) => { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, size, gl.FLOAT, false, m.stride * 4, off * 4); })); pending[name] = null; } };
  pending.drain = drains(); pending.gutter = gutters();

  const layer: CustomLayerInterface = {
    id: "scene", type: "custom", renderingMode: "3d",
    onAdd(_m, g) {
      gl = g as WebGL2RenderingContext;
      const make = (name: string, vs: string, fs: string) => {
        const p = gl.createProgram()!;
        for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) { const s = gl.createShader(t)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(name, gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
        gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error(name, gl.getProgramInfoLog(p));
        const cache = new Map<string, WebGLUniformLocation | null>(); prog[name] = { p, u: q => { if (!cache.has(q)) cache.set(q, gl.getUniformLocation(p, q)); return cache.get(q)!; } };
      };
      make("build", BUILD_VS, BUILD_FS); make("water", WATER_VS, WATER_FS); make("drain", DRAIN_VS, DRAIN_FS); make("gutter", GUTTER_VS, GUTTER_FS); make("fence", FENCE_VS, FENCE_FS); make("hole", HOLE_VS, HOLE_FS);
      upload("build", new Uint8Array(bytes!), bi!.subarray(0, nBuild), () => {
        for (const a of [0, 1, 2, 3]) gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(0, 3, gl.SHORT, false, 20, 0); gl.vertexAttribPointer(1, 4, gl.BYTE, true, 20, 8); gl.vertexAttribPointer(2, 2, gl.UNSIGNED_SHORT, false, 20, 12); gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 20, 16);
      });
      upload("water", null, wi!, () => {}); bytes = null; bi = null; wi = null; flush();
      for (const t of TEX) {
        tex[t] = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, tex[t]);
        for (const q of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST);
        for (const q of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, q, gl.CLAMP_TO_EDGE);
      }
    },
    render(_g, args) {
      if (!on) return;
      const now = performance.now(), gap = now - last; last = now; const dt = Math.min(.1, gap / 1000);
      if (gap < 200) { slow += gap; if (++frames === 45) { const r = map.getPixelRatio(); if (slow / frames > 30 && r > 1) setTimeout(() => on && map.setPixelRatio(Math.max(1, r - .25)), 0); frames = 0; slow = 0; } } // slower machines get a slightly softer picture
      rain += (rainTo - rain) * Math.min(1, dt * 2.5);
      const m = args.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>; const M = new Float32Array(16);
      for (let r = 0; r < 4; r++) { M[r] = m[r] * unit; M[4 + r] = -m[4 + r] * unit; M[8 + r] = m[8 + r] * unit; M[12 + r] = m[r] * mid.x + m[4 + r] * mid.y + m[12 + r]; }
      const c = map.getCenter(), at = F.local(c.lng, c.lat), pitch = map.getPitch() * Math.PI / 180, bear = map.getBearing() * Math.PI / 180;
      const dist = .5 * map.getCanvas().clientHeight / Math.tan(args.fov / 2) * 40075016.7 * Math.cos(c.lat * Math.PI / 180) / (512 * 2 ** map.getZoom());

      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); flush();
      TEX.forEach((t, i) => {
        gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex[t]);
        if (dirty[t]) { const row = t === "block"; gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, row ? 512 : w, row ? 1 : h, 0, gl.RED, gl.FLOAT, data[t]); dirty[t] = false; }
      });
      const use = (name: string) => {
        const { p, u } = prog[name === "nala" ? "drain" : name]; gl.useProgram(p); gl.uniformMatrix4fv(u("uM"), false, M);
        gl.uniform3f(u("uCam"), at[0] - Math.sin(bear) * Math.sin(pitch) * dist, at[1] - Math.cos(bear) * Math.sin(pitch) * dist, Math.cos(pitch) * dist);
        gl.uniform1f(u("uTime"), clock()); gl.uniform1f(u("uRain"), rain < .02 ? 0 : rain); gl.uniform2i(u("uGrid"), w, h); gl.uniform2f(u("uHalf"), half[0], half[1]);
        gl.uniform1i(u("uA"), 0); gl.uniform1i(u("uB"), 1); gl.uniform1i(u("uSaved"), 2); gl.uniform1i(u("uBlock"), 3);
        gl.uniform1f(u("uMix"), mixNow()); gl.uniform1f(u("uSaveT"), Math.min(1, Math.max(0, (now - savedAt) / 1600))); gl.bindVertexArray(vao[name]); return u;
      };
      const draw = (name: string) => { if (!counts[name]) return; const u = use(name); if (name === "drain" || name === "nala") { gl.uniform1i(u("uSel"), sel); gl.uniform1f(u("uGrow"), growLen * Math.min(1, (now - growAt) / 1800)); if (name === "nala") { gl.uniform1f(u("uGhost"), .5); gl.disable(gl.DEPTH_TEST); gl.drawElements(gl.TRIANGLES, counts[name], gl.UNSIGNED_INT, 0); gl.enable(gl.DEPTH_TEST); } gl.uniform1f(u("uGhost"), 1); } gl.drawElements(gl.TRIANGLES, counts[name], gl.UNSIGNED_INT, 0); };
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.disable(gl.BLEND);
      const sk=(window as any).__skip??""; if(!sk.includes("build")){use("build"); gl.drawElements(gl.TRIANGLES, nBuild, gl.UNSIGNED_INT, 0);}
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      if(!sk.includes("water")){use("water"); gl.drawElements(gl.TRIANGLES, nWater, gl.UNSIGNED_INT, 0);}
      if(!sk.includes("gutter")) draw("gutter"); draw("drain"); draw("nala"); draw("hole"); draw("fence");
      gl.bindVertexArray(null); gl.depthMask(true); map.triggerRepaint(); // keeps the water moving
    },
    onRemove() { on = false; Object.values(prog).forEach(q => gl.deleteProgram(q.p)); Object.values(vao).forEach(v => gl.deleteVertexArray(v)); Object.values(tex).forEach(t => gl.deleteTexture(t)); Object.values(buffers).flat().forEach(q => gl.deleteBuffer(q)); },
  };

  const pt = (i: number) => F.local(...cellLngLat(meta, i)); const holeBorn = new Map<number, number>();
  return {
    layer,
    show: (v: boolean) => { on = v; map.triggerRepaint(); },
    /** Moves the water to a new depth where it stands: every point rises or sinks on the spot, nothing slides sideways. */
    water: (to: Float32Array, ms: number) => {
      const t = mixNow(), a = new Float32Array(w * h); for (let i = 0; i < a.length; i++) a[i] = data.A[i] + (data.B[i] - data.A[i]) * t;
      data.A = a; data.B = to; dirty.A = dirty.B = true; mixAt = performance.now(); mixMs = Math.max(1, ms);
    },
    /** Marks places that had water in the first rain and stay dry now. */
    saved: (first: Float32Array | null, now: Float32Array | null) => { data.saved = first && now ? first.map((v, i) => v > .05 && now[i] <= .05 ? 1 : 0) : zero(); dirty.saved = true; savedAt = performance.now() + 1200; },
    rain: (v: number) => { rainTo = v; },
    blockage: (v: number[]) => { data.block.set(v); dirty.block = true; },
    select: (id: number | null) => { sel = id ?? -1; },
    nalas: (paths: number[][], fresh: boolean) => {
      const v: number[] = [], i: number[] = []; let len = 1;
      paths.forEach((p, k) => { const smooth = p.map((_, q) => { const a = pt(p[Math.max(0, q - 2)]), c = pt(p[q]), d = pt(p[Math.min(p.length - 1, q + 2)]); return [(a[0] + 2 * c[0] + d[0]) / 4, (a[1] + 2 * c[1] + d[1]) / 4] as [number, number]; }); const newest = k === paths.length - 1; const L = strip(v, i, smooth, 0, 15, [newest && fresh ? -1 : -2], 5); len = Math.max(len, L); });
      pending.nala = { v: new Float32Array(v), i: new Uint32Array(i), stride: 5, attrs: [[4, 0], [1, 4]] }; growLen = len; growAt = performance.now() - (fresh ? 0 : 1e5);
    },
    manholes: (cells: number[]) => {
      const v: number[] = [], i: number[] = []; let wait = 0;
      cells.forEach(c => { if (!holeBorn.has(c)) holeBorn.set(c, clock() + .12 * wait++); const [x, y] = pt(c), base = v.length / 5; for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) v.push(x, y, a, b, holeBorn.get(c)!); i.push(base, base + 1, base + 2, base + 1, base + 3, base + 2); });
      pending.hole = { v: new Float32Array(v), i: new Uint32Array(i), stride: 5, attrs: [[4, 0], [1, 4]] };
    },
    fences: (list: Fence[]) => {
      const v: number[] = [], i: number[] = [];
      for (const f of list) { const p = f.ring.map(c => F.local(c[0], c[1])); for (let k = 0; k + 1 < p.length; k++) { const base = v.length / 6; for (const [q, z] of [[p[k], 0], [p[k + 1], 0], [p[k], 1], [p[k + 1], 1]] as [[number, number], number][]) v.push(q[0], q[1], z, k, f.done ? 1 : 0, f.on ? 1 : 0); i.push(base, base + 1, base + 2, base + 1, base + 3, base + 2); } }
      pending.fence = { v: new Float32Array(v), i: new Uint32Array(i), stride: 6, attrs: [[4, 0], [2, 4]] };
    },
  };
}
export type Scene = ReturnType<typeof createScene>;

/** Ear clipping for a simple outline. `s` is 1 when the points run counter-clockwise. */
function triangulate(p: [number, number][], s: number): number[] {
  const ids = p.map((_, i) => i); const out: number[] = [];
  const cross = (a: number, b: number, c: number) => s * ((p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]));
  while (ids.length > 3) {
    let cut = -1;
    for (let i = 0; i < ids.length; i++) {
      const a = ids[(i + ids.length - 1) % ids.length], b = ids[i], c = ids[(i + 1) % ids.length];
      if (cross(a, b, c) <= 0) continue;
      if (ids.some(q => q !== a && q !== b && q !== c && cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0)) continue;
      cut = i; out.push(a, b, c); break;
    }
    if (cut < 0) cut = 0; ids.splice(cut, 1);
  }
  if (ids.length === 3) out.push(ids[0], ids[1], ids[2]);
  return out;
}
