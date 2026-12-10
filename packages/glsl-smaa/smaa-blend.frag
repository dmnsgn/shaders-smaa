precision highp float;

#ifndef SMAA_REPROJECTION
  #define SMAA_REPROJECTION 0
#endif

/**
 * Decodes the velocity buffer: override it when velocity is stored encoded.
 * Velocity is expected in texture coordinates, pointing from the previous frame
 * to the current one.
 */
#ifndef SMAA_DECODE_VELOCITY
  #define SMAA_DECODE_VELOCITY(sample) sample.rg
#endif

#define mad(a, b, c) (a * b + c)

uniform sampler2D uColorTexture;
uniform sampler2D uBlendTexture;

#if SMAA_REPROJECTION
  uniform sampler2D uVelocityTexture;
#endif

uniform vec2 uTexelSize;

varying vec2 vTexCoord0;
varying vec4 vOffset;

/**
 * HDR support for the blend and resolve passes, an addition to the reference: a
 * value far above 1 dominates the mix and leaves the edge jagged, unless colors
 * are compressed before mixing and expanded after. Define SMAA_HDR_INPUT when
 * colors go above 1.
 *
 * Based on "Tone Mapping", Brian Karis (tone map, average, then invert):
 * https://graphicrants.blogspot.com/2013/12/tone-mapping.html
 * and "Optimized Reversible Tonemapper for Resolve", Timothy Lottes (scale by the
 * largest channel, so the weight doesn't depend on hue):
 * https://gpuopen.com/learn/optimized-reversible-tonemapper-for-resolve/
 * Modified to only apply the x / (1 + x) curve to the part above 1.
 */

// Largest finite half float value.
#define SMAA_HDR_MAX 65504.0

/**
 * Identity up to 1, so SDR colors mix as they do without it, and tends to 2
 * above. Scales by the largest channel to keep hue. Alpha is left as is: it can
 * hold the packed velocity.
 */
vec4 SMAACompressColor(vec4 color) {
  #ifdef SMAA_HDR_INPUT
    // An infinite channel would turn into NaN
    vec3 rgb = min(color.rgb, vec3(SMAA_HDR_MAX));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    if (peak > 1.0) color.rgb = rgb * ((2.0 - 1.0 / peak) / peak);
  #endif
  return color;
}

/**
 * Inverse of SMAACompressColor.
 */
vec4 SMAAExpandColor(vec4 color) {
  #ifdef SMAA_HDR_INPUT
    float peak = max(color.r, max(color.g, color.b));
    if (peak > 1.0) color.rgb /= peak * max(2.0 - peak, 1.0 / SMAA_HDR_MAX);
  #endif
  return color;
}


/**
 * Conditional move:
 */
void SMAAMovc(bvec2 cond, inout vec2 variable, vec2 value) {
  if (cond.x) variable.x = value.x;
  if (cond.y) variable.y = value.y;
}

void SMAAMovc(bvec4 cond, inout vec4 variable, vec4 value) {
  SMAAMovc(cond.xy, variable.xy, value.xy);
  SMAAMovc(cond.zw, variable.zw, value.zw);
}

void main() {
  vec4 color;

  // Fetch the blending weights for current pixel:
  vec4 a;
  a.x = texture2D(uBlendTexture, vOffset.xy).a; // Right
  a.y = texture2D(uBlendTexture, vOffset.zw).g; // Top
  a.wz = texture2D(uBlendTexture, vTexCoord0).xz; // Bottom / Left

  // Is there any blending weight with a value greater than 0.0?
  if (dot(a, vec4(1.0, 1.0, 1.0, 1.0)) < 1e-5) {
    color = texture2D(uColorTexture, vTexCoord0); // LinearSampler

    #if SMAA_REPROJECTION
      vec2 velocity = SMAA_DECODE_VELOCITY(texture2D(uVelocityTexture, vTexCoord0));

      // Pack velocity into the alpha channel:
      color.a = sqrt(5.0 * length(velocity));
    #endif
  } else {
    bool h = max(a.x, a.z) > max(a.y, a.w); // max(horizontal) > max(vertical)

    // Calculate the blending offsets:
    vec4 blendingOffset = vec4(0.0, a.y, 0.0, a.w);
    vec2 blendingWeight = a.yw;
    SMAAMovc(bvec4(h, h, h, h), blendingOffset, vec4(a.x, 0.0, a.z, 0.0));
    SMAAMovc(bvec2(h, h), blendingWeight, a.xz);
    blendingWeight /= dot(blendingWeight, vec2(1.0, 1.0));

    // Calculate the texture coordinates:
    vec4 blendingCoord = mad(blendingOffset, vec4(uTexelSize, -uTexelSize), vTexCoord0.xyxy);

    #ifdef SMAA_HDR_INPUT
      // Bilinear filtering would mix HDR colors before they are compressed. Each
      // tap only mixes the pixel with one neighbor, so three texel fetches
      // replace it:
      vec2 direction = h ? vec2(uTexelSize.x, 0.0) : vec2(0.0, uTexelSize.y);
      vec2 neighborWeight = blendingWeight * (h ? blendingOffset.xz : blendingOffset.yw);

      color = (1.0 - neighborWeight.x - neighborWeight.y) * SMAACompressColor(texture2D(uColorTexture, vTexCoord0));
      color += neighborWeight.x * SMAACompressColor(texture2D(uColorTexture, vTexCoord0 + direction));
      color += neighborWeight.y * SMAACompressColor(texture2D(uColorTexture, vTexCoord0 - direction));
      color = SMAAExpandColor(color);
    #else
      // We exploit bilinear filtering to mix current pixel with the chosen
      // neighbor:
      color = blendingWeight.x * texture2D(uColorTexture, blendingCoord.xy); // LinearSampler
      color += blendingWeight.y * texture2D(uColorTexture, blendingCoord.zw); // LinearSampler
    #endif

    #if SMAA_REPROJECTION
      // Antialias velocity for proper reprojection in a later stage:
      vec2 velocity = blendingWeight.x * (SMAA_DECODE_VELOCITY(texture2D(uVelocityTexture, blendingCoord.xy)));
      velocity += blendingWeight.y * (SMAA_DECODE_VELOCITY(texture2D(uVelocityTexture, blendingCoord.zw)));

      // Pack velocity into the alpha channel:
      color.a = sqrt(5.0 * length(velocity));
    #endif
  }

  gl_FragColor = color;
}
