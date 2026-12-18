// This module only needs a source canvas and a container; it does not use p5.js.
import { FlipDotState } from './flip-dot-state.js'
import { DOT_COLUMNS, DOT_ROWS } from './display-config.js'

const vertexSource = `
  attribute vec2 aPosition;
  varying vec2 vUv;

  void main() {
    vUv = (aPosition + 1.0) * 0.5;
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`

const fragmentSource = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
  #else
    precision mediump float;
  #endif
  uniform sampler2D uDots;
  uniform vec2 uSize;
  uniform vec2 uGrid;
  uniform vec2 uBufferSize;
  varying vec2 vUv;

  // Analytic ray intersection with a finite cylinder: both painted faces and rim.
  float diskHit(vec3 origin, vec3 ray, float radius, float halfDepth,
    out vec3 normal, out float face) {
    float nearest = 1000.0;
    normal = vec3(0.0, 0.0, 1.0);
    face = 0.0;
    if (abs(ray.z) > 0.0001) {
      for (int i = 0; i < 2; i++) {
        float side = i == 0 ? 1.0 : -1.0;
        float t = (side * halfDepth - origin.z) / ray.z;
        vec2 point = origin.xy + t * ray.xy;
        if (t > 0.001 && t < nearest && dot(point, point) <= radius * radius) {
          nearest = t;
          normal = vec3(0.0, 0.0, side);
          face = side;
        }
      }
    }
    float a = dot(ray.xy, ray.xy);
    float b = dot(origin.xy, ray.xy);
    float c = dot(origin.xy, origin.xy) - radius * radius;
    float discriminant = b * b - a * c;
    if (a > 0.00001 && discriminant >= 0.0) {
      float root = sqrt(discriminant);
      for (int i = 0; i < 2; i++) {
        float t = (-b + (i == 0 ? -root : root)) / a;
        vec3 point = origin + t * ray;
        if (t > 0.001 && t < nearest && abs(point.z) <= halfDepth) {
          nearest = t;
          normal = vec3(normalize(point.xy), 0.0);
          face = 0.0;
        }
      }
    }
    return nearest;
  }

  float grain(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
  }

  vec3 renderDot(vec2 position, vec2 cellId, float radius, float angle) {
    // The axle runs bottom-left to top-right at exactly 45 degrees.
    vec2 axle = vec2(0.70710678);
    vec2 across = vec2(-axle.y, axle.x);
    vec2 p = vec2(dot(position, axle), dot(position, across));
    float sine = sin(angle);
    float cosine = cos(angle);
    mat3 rotation = mat3(1.0, 0.0, 0.0, 0.0, cosine, sine, 0.0, -sine, cosine);
    float halfDepth = 0.24;
    float distanceFromCenter = length(p);
    float variation = grain(cellId + 0.5);

    // Matte mounting plate with a recessed circular socket and two axle ends.
    float socket = 1.0 - smoothstep(radius + 0.05, radius + 0.5, distanceFromCenter);
    float lip = smoothstep(radius + 0.05, radius + 0.3, distanceFromCenter)
      * (1.0 - smoothstep(radius + 0.3, radius + 0.65, distanceFromCenter));
    float plateGrain = grain(floor((position + cellId * 10.0) * 3.0));
    vec3 color = vec3(mix(0.017 + plateGrain * 0.002, 0.003, socket));
    color += lip * 0.008 * clamp(0.5 + position.y / radius, 0.0, 1.0);
    float pin = (1.0 - smoothstep(0.18, 0.38, abs(p.y)))
      * smoothstep(radius - 0.45, radius - 0.2, abs(p.x))
      * (1.0 - smoothstep(radius + 0.25, radius + 0.5, abs(p.x)));
    color = mix(color, vec3(0.065), pin);

    vec3 worldLight = normalize(vec3(-0.45, 0.65, 1.4));
    vec3 light = vec3(dot(worldLight.xy, axle), dot(worldLight.xy, across), worldLight.z);
    vec3 localLight = rotation * light;
    vec3 unusedNormal;
    float unusedFace;
    // Cast the actual rotating disk's shadow onto the backing plate.
    vec3 backingPoint = vec3(p, -radius - 0.6);
    float shadow = diskHit(rotation * backingPoint, localLight,
      radius, halfDepth, unusedNormal, unusedFace);
    if (shadow < 1000.0) color *= 0.36;

    // A mild perspective makes the approaching edge grow as the disk turns.
    vec3 origin = rotation * vec3(0.0, 0.0, 48.0);
    vec3 ray = rotation * normalize(vec3(p, -48.0));
    vec3 normal;
    float face;
    float hit = diskHit(origin, ray, radius, halfDepth, normal, face);
    if (hit < 1000.0) {
      vec3 point = origin + hit * ray;
      bool rim = abs(face) < 0.5;
      if (!rim) {
        // Beveled edge normals catch a narrow highlight without a painted outline.
        float bevel = smoothstep(radius - 0.26, radius, length(point.xy));
        normal = normalize(mix(normal, vec3(normalize(point.xy + vec2(0.00001)), face * 0.4), bevel));
      }
      float diffuse = max(dot(normal, localLight), 0.0);
      vec3 halfVector = normalize(localLight - ray);
      float specular = pow(max(dot(normal, halfVector), 0.0), rim ? 30.0 : 65.0);
      float white = face < -0.5 ? 1.0 : 0.0;
      float materialGrain = grain(floor(point.xy * 14.0) + cellId * 19.0);
      float albedo = rim ? 0.026 : mix(0.0025, 0.89, white);
      albedo *= 0.98 + 0.02 * variation + (materialGrain - 0.5) * 0.012;
      color = vec3(albedo * (0.25 + 0.82 * diffuse));
      color += specular * (rim ? 0.1 : mix(0.012, 0.025, white));
      // Slight occlusion near the pivot gives the disk a sense of depth.
      color *= 0.97 + 0.03 * smoothstep(0.0, 0.8, abs(point.y));
    }
    return color;
  }

  void main() {
    vec2 grid = uGrid;
    vec2 cell = vUv * grid;
    vec2 cellId = floor(cell);
    vec2 sampleUv = (cellId + 0.5) / grid;
    vec2 encoded = texture2D(uDots, vec2(sampleUv.x, 1.0 - sampleUv.y)).rg;
    float angle = (encoded.r * (256.0 / 257.0) + encoded.g / 257.0)
      * 4.14159265 - 0.5;
    vec2 cellSize = uSize / grid;
    // Keep the disk, axle, and bevel proportions consistent as the canvas scales.
    float scale = 10.0 / min(cellSize.x, cellSize.y);
    float radius = 4.0;
    vec2 position = (fract(cell) - 0.5) * cellSize * scale;
    vec2 pixel = uSize / uBufferSize * scale;
    // Four subpixel rays keep thin diagonal edges stable during fast flips.
    vec3 color = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec2 offset = vec2(i == 0 || i == 2 ? -0.25 : 0.25,
        i < 2 ? -0.25 : 0.25) * pixel;
      color += renderDot(position + offset, cellId, radius, angle);
    }
    gl_FragColor = vec4(pow(max(color * 0.25, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
  }
`

export function createShaderOverlay(sourceCanvas, container, { onImpacts } = {}) {
  const canvas = document.createElement('canvas')
  canvas.className = 'shader-overlay'
  canvas.hidden = true
  canvas.setAttribute('aria-hidden', 'true')

  const gl = canvas.getContext('webgl', { depth: false, antialias: false })
  if (!gl) throw new Error('WebGL is unavailable in this browser.')

  // Read just one source pixel per dot, rather than the full-resolution canvas.
  const sampler = document.createElement('canvas')
  const context = sampler.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Canvas sampling is unavailable in this browser.')
  let dots

  function compile(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader)
      gl.deleteShader(shader)
      throw new Error(message)
    }
    return shader
  }

  const vertex = compile(gl.VERTEX_SHADER, vertexSource)
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource)
  const program = gl.createProgram()
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(message)
  }
  gl.useProgram(program)

  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1, 1, -1, -1, 1, 1, 1,
  ]), gl.STATIC_DRAW)
  const position = gl.getAttribLocation(program, 'aPosition')
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)

  const texture = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.uniform1i(gl.getUniformLocation(program, 'uDots'), 0)
  gl.uniform2f(gl.getUniformLocation(program, 'uGrid'), DOT_COLUMNS, DOT_ROWS)
  const size = gl.getUniformLocation(program, 'uSize')
  const bufferSize = gl.getUniformLocation(program, 'uBufferSize')

  let enabled = false
  let frame
  let lastTime

  function render(time = performance.now()) {
    if (!enabled) return
    if (canvas.width !== sourceCanvas.width || canvas.height !== sourceCanvas.height) {
      canvas.width = sourceCanvas.width
      canvas.height = sourceCanvas.height
      gl.viewport(0, 0, canvas.width, canvas.height)
    }
    gl.uniform2f(size, sourceCanvas.clientWidth, sourceCanvas.clientHeight)
    gl.uniform2f(bufferSize, canvas.width, canvas.height)
    const columns = DOT_COLUMNS
    const rows = DOT_ROWS
    if (!dots || sampler.width !== columns || sampler.height !== rows) {
      sampler.width = columns
      sampler.height = rows
      context.imageSmoothingEnabled = false
      dots = new FlipDotState(columns * rows)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, columns, rows, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    context.clearRect(0, 0, columns, rows)
    context.drawImage(sourceCanvas, 0, 0, columns, rows)
    const source = context.getImageData(0, 0, columns, rows).data
    const elapsed = lastTime === undefined ? 0 : (time - lastTime) / 1000
    lastTime = time
    const pixels = dots.update(source, elapsed, time / 1000)
    if (dots.events.length) onImpacts?.(dots.events, columns)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, columns, rows,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    frame = requestAnimationFrame(render)
  }

  container.append(canvas)

  return {
    setEnabled(value) {
      enabled = Boolean(value)
      cancelAnimationFrame(frame)
      canvas.hidden = !enabled
      lastTime = undefined
      if (enabled) render()
    },
    destroy() {
      enabled = false
      cancelAnimationFrame(frame)
      gl.deleteTexture(texture)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      canvas.remove()
    },
  }
}
