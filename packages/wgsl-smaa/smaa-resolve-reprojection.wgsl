// HDR support for the blend and resolve chunks, an addition to the reference: a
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

// Default velocity decoding for the blend and resolve chunks: velocity stored
// in the red and green channels, in texture coordinates, pointing from the
// previous frame to the current one. Replace it with your own
// smaaDecodeVelocity() when yours is encoded or points the other way.
fn smaaDecodeVelocity(sample: vec4f) -> vec2f {
  return sample.rg;
}

// SMAA temporal resolve (optional pass): blends the current frame with the
// previous one for the 2x temporal modes. Takes textures as parameters and
// declares no bindings. Requires the hdr chunk, and smaaDecodeVelocity(), eg.
// from the velocity chunk.

// Range: [0, 80]. The higher, the sooner a moving pixel stops blending with
// its history.
override SMAA_REPROJECTION_WEIGHT_SCALE: f32 = 30.0;

fn smaaResolve(
  currentColorTex: texture_2d<f32>,
  previousColorTex: texture_2d<f32>,
  colorSampler: sampler,
  texCoord: vec2f
) -> vec4f {
  let current = smaaCompressColor(textureSampleLevel(currentColorTex, colorSampler, texCoord, 0.0));
  let previous = smaaCompressColor(textureSampleLevel(previousColorTex, colorSampler, texCoord, 0.0));
  return smaaExpandColor(mix(current, previous, 0.5));
}

// Expects the current color's alpha written by
// smaaNeighborhoodBlendingReprojection, and the same velocity texture.
fn smaaResolveReprojection(
  currentColorTex: texture_2d<f32>,
  previousColorTex: texture_2d<f32>,
  colorSampler: sampler,
  velocityTex: texture_2d<f32>,
  velocitySampler: sampler,
  texCoord: vec2f
) -> vec4f {
  // Velocity is assumed to be calculated for motion blur, so it is inverted
  // for reprojection
  let velocity = -smaaDecodeVelocity(textureSampleLevel(velocityTex, velocitySampler, texCoord, 0.0));

  let current = smaaCompressColor(textureSampleLevel(currentColorTex, colorSampler, texCoord, 0.0));
  let previous = smaaCompressColor(textureSampleLevel(previousColorTex, colorSampler, texCoord + velocity, 0.0));

  // Attenuate the previous pixel if the velocity is different
  let delta = abs(current.a * current.a - previous.a * previous.a) / 5.0;
  let weight = 0.5 * saturate(1.0 - sqrt(delta) * SMAA_REPROJECTION_WEIGHT_SCALE);

  return smaaExpandColor(mix(current, previous, weight));
}


struct VertexInput {
  @location(0) position: vec2f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) texCoord: vec2f,
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  return VertexOutput(
    vec4f(input.position, 0.0, 1.0),
    vec2f(input.position.x * 0.5 + 0.5, 0.5 - input.position.y * 0.5)
  );
}

@group(0) @binding(0) var uPointSampler: sampler;
@group(0) @binding(1) var uCurrentColorTexture: texture_2d<f32>;
@group(0) @binding(2) var uPreviousColorTexture: texture_2d<f32>;
@group(0) @binding(3) var uVelocityTexture: texture_2d<f32>;

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  return smaaResolveReprojection(
    uCurrentColorTexture,
    uPreviousColorTexture,
    uPointSampler,
    uVelocityTexture,
    uPointSampler,
    input.texCoord
  );
}
