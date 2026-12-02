#!/usr/bin/env node
/* Render the salt-flat and clay-playa ground textures (GL_PLAYA in js/main.js) to PNGs,
   with the exact shader code the game uses, in headless Chromium (Playwright).

     node tools/texture_preview.js [out_dir]      (default: shots/)

   Writes texture_salt.png and texture_clay.png: each a row of square panels, from
   3 m across (what you see under the truck) to 200 m across (far: detail fades to the
   mean colour). Albedo only, sRGB, no lighting. */
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'js/main.js'), 'utf8');
const grab = (name) => { const m = main.match(new RegExp('const ' + name + ' = `([\\s\\S]*?)`;')); if (!m) throw new Error(name + ' not found'); return m[1]; };
const GLSL = grab('GL_NOISE') + grab('GL_PLAYA');
const out = process.argv[2] || path.join(root, 'shots');
const SPANS = [3, 12, 50, 200], PX = 420;

const page = `<!DOCTYPE html><canvas id=c width=${PX} height=${PX}></canvas><script>
const gl = document.getElementById('c').getContext('webgl2', { preserveDrawingBuffer: true });
const vs = '#version 300 es\\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }';
const fsrc = '#version 300 es\\nprecision highp float; in vec2 uv; out vec4 o; uniform float span; uniform int kind; uniform vec2 org;\\n'
  + ${JSON.stringify(GLSL)}
  + 'void main(){ vec2 q = org + uv * span; float fw = span / ${PX}.0;'
  + ' vec3 c = kind == 0 ? saltCrust(q, fw) : clayPlaya(q, fw); o = vec4(pow(c, vec3(1.0 / 2.2)), 1.0); }';
function sh(t, s){ const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; }
const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fsrc)); gl.linkProgram(pr); gl.useProgram(pr);
const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
window.draw = (kind, span) => { gl.uniform1f(gl.getUniformLocation(pr, 'span'), span); gl.uniform1i(gl.getUniformLocation(pr, 'kind'), kind);
  gl.uniform2f(gl.getUniformLocation(pr, 'org'), 3021.0, 5172.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); return document.getElementById('c').toDataURL('image/png'); };
</script>`;

(async () => {
  const br = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const pg = await br.newPage({ viewport: { width: PX, height: PX } });
  const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  await pg.setContent(page);
  if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
  const strip = await br.newPage({ viewport: { width: PX * SPANS.length, height: PX + 34 } });
  for (const [kind, name] of [[0, 'salt'], [1, 'clay']]) {
    const urls = [];
    for (const s of SPANS) urls.push(await pg.evaluate(([k, s]) => window.draw(k, s), [kind, s]));
    await strip.setContent(`<body style="margin:0;background:#222;font:14px sans-serif;color:#eee;display:flex">${urls.map((u, i) =>
      `<div><img src="${u}" style="display:block"><div style="padding:8px">${name === 'salt' ? 'Salt crust' : 'Clay playa'}, ${SPANS[i]} m across</div></div>`).join('')}</body>`);
    await strip.screenshot({ path: path.join(out, `texture_${name}.png`) });
    console.log('wrote', path.join(out, `texture_${name}.png`));
  }
  await br.close();
})();
