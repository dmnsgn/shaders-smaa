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

// SMAA pass 3: neighborhood blending. Mixes each pixel with the neighbor its
// blending weights point at, exploiting bilinear filtering to do it in one tap
// per direction. Takes textures as parameters and declares no bindings.
// Requires the hdr chunk, and smaaDecodeVelocity(), eg. from the velocity chunk.

// Coordinates of the right and top neighbors' weights. Affine in texCoord, so
// they can be computed in the vertex stage and interpolated.
fn smaaNeighborhoodBlendingOffset(texCoord: vec2f, texelSize: vec2f) -> vec4f {
  return texelSize.xyxy * vec4f(1.0, 0.0, 0.0, 1.0) + texCoord.xyxy;
}

// Where to sample the color, and how much of each tap to take. Without any
// blending weight, it is the pixel itself at full weight.
struct SmaaBlendingTaps {
  coords: vec4f,
  weights: vec2f,
}

fn smaaNeighborhoodBlendingTaps(
  blendTex: texture_2d<f32>,
  blendSampler: sampler,
  texelSize: vec2f,
  texCoord: vec2f,
  offset: vec4f
) -> SmaaBlendingTaps {
  // Fetch the blending weights for the current pixel
  let bottomLeft = textureSampleLevel(blendTex, blendSampler, texCoord, 0.0);
  let a = vec4f(
    textureSampleLevel(blendTex, blendSampler, offset.xy, 0.0).a, // Right
    textureSampleLevel(blendTex, blendSampler, offset.zw, 0.0).g, // Top
    bottomLeft.z, // Left
    bottomLeft.x // Bottom
  );

  // Is there any blending weight with a value greater than 0.0?
  if (dot(a, vec4f(1.0)) < 1e-5) {
    return SmaaBlendingTaps(texCoord.xyxy, vec2f(1.0, 0.0));
  }

  let h = max(a.x, a.z) > max(a.y, a.w); // max(horizontal) > max(vertical)

  let blendingOffset = select(vec4f(0.0, a.y, 0.0, a.w), vec4f(a.x, 0.0, a.z, 0.0), h);
  var blendingWeight = select(a.yw, a.xz, h);
  blendingWeight /= dot(blendingWeight, vec2f(1.0));

  return SmaaBlendingTaps(
    blendingOffset * vec4f(texelSize, -texelSize) + texCoord.xyxy,
    blendingWeight
  );
}

// Bilinear filtering would mix HDR colors before they are compressed. Each tap
// only mixes the pixel with one neighbor, so three loads replace it.
fn smaaNeighborhoodBlendingSampleHdr(tex: texture_2d<f32>, taps: SmaaBlendingTaps) -> vec4f {
  let size = vec2f(textureDimensions(tex));
  let last = vec2i(size) - 1;

  // The taps sit on either side of the pixel along one axis. Their weights are
  // proportional to their distances, and a neighbor's share of its tap is that
  // distance in pixels.
  let span = taps.coords.xy - taps.coords.zw;
  let direction = vec2i(sign(span));
  let pixel = vec2i(mix(taps.coords.zw, taps.coords.xy, taps.weights.y) * size);
  let neighborWeights = taps.weights * taps.weights * dot(span, size);

  return smaaExpandColor(
    (1.0 - neighborWeights.x - neighborWeights.y) * smaaCompressColor(textureLoad(tex, pixel, 0)) +
    neighborWeights.x * smaaCompressColor(textureLoad(tex, min(pixel + direction, last), 0)) +
    neighborWeights.y * smaaCompressColor(textureLoad(tex, max(pixel - direction, vec2i(0)), 0))
  );
}

fn smaaNeighborhoodBlendingSample(
  tex: texture_2d<f32>,
  texSampler: sampler,
  taps: SmaaBlendingTaps
) -> vec4f {
  // Without any blending weight, both taps are the pixel: nothing to mix
  if (SMAA_HDR_INPUT && any(taps.coords.xy != taps.coords.zw)) {
    return smaaNeighborhoodBlendingSampleHdr(tex, taps);
  }

  // Bilinear filtering mixes the current pixel with the chosen neighbor
  var color = taps.weights.x * textureSampleLevel(tex, texSampler, taps.coords.xy, 0.0);
  if (taps.weights.y > 0.0) {
    color += taps.weights.y * textureSampleLevel(tex, texSampler, taps.coords.zw, 0.0);
  }
  return color;
}

fn smaaNeighborhoodBlending(
  colorTex: texture_2d<f32>,
  colorSampler: sampler,
  blendTex: texture_2d<f32>,
  blendSampler: sampler,
  texelSize: vec2f,
  texCoord: vec2f,
  offset: vec4f
) -> vec4f {
  let taps = smaaNeighborhoodBlendingTaps(blendTex, blendSampler, texelSize, texCoord, offset);
  return smaaNeighborhoodBlendingSample(colorTex, colorSampler, taps);
}

// Packs the antialiased velocity into the alpha channel, for
// smaaResolveReprojection.
fn smaaNeighborhoodBlendingReprojection(
  colorTex: texture_2d<f32>,
  colorSampler: sampler,
  blendTex: texture_2d<f32>,
  blendSampler: sampler,
  velocityTex: texture_2d<f32>,
  velocitySampler: sampler,
  texelSize: vec2f,
  texCoord: vec2f,
  offset: vec4f
) -> vec4f {
  let taps = smaaNeighborhoodBlendingTaps(blendTex, blendSampler, texelSize, texCoord, offset);
  let color = smaaNeighborhoodBlendingSample(colorTex, colorSampler, taps);
  // Decoded per tap, as the decoding need not be linear
  var velocity = taps.weights.x *
    smaaDecodeVelocity(textureSampleLevel(velocityTex, velocitySampler, taps.coords.xy, 0.0));
  if (taps.weights.y > 0.0) {
    velocity += taps.weights.y *
      smaaDecodeVelocity(textureSampleLevel(velocityTex, velocitySampler, taps.coords.zw, 0.0));
  }
  return vec4f(color.rgb, sqrt(5.0 * length(velocity)));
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

@group(0) @binding(0) var uLinearSampler: sampler;
@group(0) @binding(1) var uColorTexture: texture_2d<f32>;
@group(0) @binding(2) var uBlendTexture: texture_2d<f32>;
@group(0) @binding(3) var uVelocityTexture: texture_2d<f32>;

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  let texelSize = 1.0 / vec2f(textureDimensions(uColorTexture));

  return smaaNeighborhoodBlendingReprojection(
    uColorTexture,
    uLinearSampler,
    uBlendTexture,
    uLinearSampler,
    uVelocityTexture,
    uLinearSampler,
    texelSize,
    input.texCoord,
    smaaNeighborhoodBlendingOffset(input.texCoord, texelSize)
  );
}
