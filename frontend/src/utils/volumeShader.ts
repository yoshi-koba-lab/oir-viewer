/**
 * The volume ray-marching shaders, shared by the interactive 3D view and the
 * plate export renderer.
 *
 * Extracted so the two cannot drift: a plate PDF that shaded its wells even
 * slightly differently from what the user set up on screen would be a figure
 * that does not match the inspection it came from.
 */

/** Shared perspective: a different FOV crops a Plate PDF unlike the tuned view. */
export const VOLUME_CAMERA_FOV_DEG = 50;

export const vertexShader = `
  out vec3 vOrigin;
  out vec3 vDirection;
  uniform vec3 cameraPos;

  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    vOrigin = cameraPos;
    vDirection = position - cameraPos;
  }
`;

/** No ray takes more samples than this, however deep the stack. */
const MAX_SAMPLES = 1024;

/**
 * Fragment shader (GLSL3): the brightest colour along each ray through the
 * volume. Up to 4 channels with individual colors and contrast.
 */
export const fragmentShader = `
  precision highp float;
  precision highp sampler3D;

  in vec3 vOrigin;
  in vec3 vDirection;

  out vec4 fragColor;

  uniform sampler3D uVolume0;
  uniform sampler3D uVolume1;
  uniform sampler3D uVolume2;
  uniform sampler3D uVolume3;
  uniform int uNumChannels;
  uniform vec3 uColors[4];
  uniform float uMins[4];
  uniform float uMaxs[4];
  uniform bool uVisible[4];
  // Samples per ray, unless the ray passes more planes than that.
  uniform int uSteps;
  // Sub-range of the stack to render, in normalised volume Z (0..1).
  uniform float uZMin;
  uniform float uZMax;
  // Source-image crop, expressed in the volume's normalized X/Y plane.
  // Defaults are the full plane; the interactive viewer narrows these only
  // after a verified crop completion, while PlateRenderer leaves them full.
  uniform vec2 uCropMin;
  uniform vec2 uCropMax;

  vec2 intersectBox(vec3 orig, vec3 dir, vec3 low, vec3 high) {
    dir += vec3(equal(dir, vec3(0.0))) * 1e-6;   // 0/0 on a face of the box
    vec3 tMin = (low - orig) / dir;
    vec3 tMax = (high - orig) / dir;
    vec3 t1 = min(tMin, tMax);
    vec3 t2 = max(tMin, tMax);
    float tNear = max(max(t1.x, t1.y), t1.z);
    float tFar = min(min(t2.x, t2.y), t2.z);
    return vec2(tNear, tFar);
  }

  float sampleChannel(int ch, vec3 pos) {
    if (ch == 0) return textureLod(uVolume0, pos, 0.0).r;
    if (ch == 1) return textureLod(uVolume1, pos, 0.0).r;
    if (ch == 2) return textureLod(uVolume2, pos, 0.0).r;
    if (ch == 3) return textureLod(uVolume3, pos, 0.0).r;
    return 0.0;
  }

  void main() {
    // The part of the volume to show: the crop, and the selected planes.
    // Model +y is screen-up, but texture row 0 is the TOP of the source image
    // (the same row the 2D view draws at the top). Sampling model y directly
    // drew every volume upside down relative to 2D; mirroring y, here and in
    // the loop, gives 3D, 3D saves and plate figures the 2D orientation.
    vec3 low = vec3(uCropMin.x, 1.0 - uCropMax.y, uZMin);
    vec3 high = vec3(uCropMax.x, 1.0 - uCropMin.y, uZMax);

    vec3 rayDir = normalize(vDirection);
    vec2 bounds = intersectBox(vOrigin, rayDir, low, high);
    if (uNumChannels == 0 || bounds.x > bounds.y) discard;
    bounds.x = max(bounds.x, 0.0);

    // Read the volume where the ray passes a plane of the stack, and in between
    // often enough for the voxels it crosses there. A fixed number of samples
    // spent 200 of them on a stack of seven planes, yet missed the planes
    // themselves and skipped some of a stack deeper than that.
    vec3 size = vec3(textureSize(uVolume0, 0));
    vec3 speed = rayDir * size;                       // voxels per unit of t
    float zSpeed = max(abs(speed.z), 1e-4);
    float span = bounds.y - bounds.x;
    float wanted = max(2.0, ceil(6.0 * max(abs(speed.x), abs(speed.y)) / zSpeed));
    float allowed = floor(float(uSteps) / max(span * zSpeed, 1e-4));
    float pieces = max(1.0, min(wanted, allowed));    // samples per plane
    float stepSize = max(1.0 / (zSpeed * pieces), span / ${MAX_SAMPLES - 1}.0);
    float entry = ((vOrigin.z + rayDir.z * bounds.x) * size.z - 0.5) * pieces * sign(speed.z);
    float start = bounds.x + (ceil(entry) - entry) * stepSize;
    if (start > bounds.y) start = 0.5 * (bounds.x + bounds.y);   // cuts a corner

    // Half a voxel inside the box lie the centres of its outermost voxels.
    // Beyond them, interpolation would mix in what was left out.
    vec3 middle = 0.5 * (low + high);
    vec3 first = min(low + 0.5 / size, middle);
    vec3 last = max(high - 0.5 / size, middle);

    vec3 maxColor = vec3(0.0);
    for (int i = 0; i < ${MAX_SAMPLES}; i++) {
      float t = start + float(i) * stepSize;
      if (t > bounds.y) break;
      vec3 tex = clamp(vOrigin + rayDir * t, first, last);
      tex.y = 1.0 - tex.y;

      vec3 color = vec3(0.0);
      for (int ch = 0; ch < 4; ch++) {
        if (ch >= uNumChannels) break;
        if (!uVisible[ch]) continue;

        float raw = sampleChannel(ch, tex);
        float rangeInv = 1.0 / max(uMaxs[ch] - uMins[ch], 0.001);
        float norm = clamp((raw - uMins[ch]) * rangeInv, 0.0, 1.0);
        color += uColors[ch] * norm;
      }

      maxColor = max(maxColor, color);
    }

    fragColor = vec4(maxColor, 1.0);
  }
`;
