export default /* wgsl */ `// HDR support for the blend and resolve chunks, an addition to the reference: a
// value far above 1 dominates the mix and leaves the edge jagged, unless colors
// are compressed before mixing and expanded after.
//
// Based on "Tone Mapping", Brian Karis (tone map, average, then invert):
// https://graphicrants.blogspot.com/2013/12/tone-mapping.html
// and "Optimized Reversible Tonemapper for Resolve", Timothy Lottes (scale by the
// largest channel, so the weight doesn't depend on hue):
// https://gpuopen.com/learn/optimized-reversible-tonemapper-for-resolve/
// Modified to only apply the x / (1 + x) curve to the part above 1.

// Set it when colors go above 1.
override SMAA_HDR_INPUT: bool = false;

// Largest finite rgba16float value.
const SMAA_HDR_MAX: f32 = 65504.0;

// Identity up to 1, so SDR colors mix as they do without it, and tends to 2
// above. Scales by the largest channel to keep hue. Alpha is left as is: it can
// hold the packed velocity.
fn smaaCompressColor(color: vec4f) -> vec4f {
  if (!SMAA_HDR_INPUT) {
    return color;
  }
  // An infinite channel would turn into NaN
  let rgb = min(color.rgb, vec3f(SMAA_HDR_MAX));
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  if (peak <= 1.0) {
    return color;
  }
  return vec4f(rgb * ((2.0 - 1.0 / peak) / peak), color.a);
}

// Inverse of smaaCompressColor().
fn smaaExpandColor(color: vec4f) -> vec4f {
  if (!SMAA_HDR_INPUT) {
    return color;
  }
  let peak = max(color.r, max(color.g, color.b));
  if (peak <= 1.0) {
    return color;
  }
  return vec4f(color.rgb / (peak * max(2.0 - peak, 1.0 / SMAA_HDR_MAX)), color.a);
}
`;
