export default /* wgsl */ `// SMAA pass 3: neighborhood blending. Mixes each pixel with the neighbor its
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
`;
