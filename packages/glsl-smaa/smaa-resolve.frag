precision highp float;

#ifndef SMAA_REPROJECTION
  #define SMAA_REPROJECTION 0
#endif

/**
 * Multiplier for the velocity weighting: the higher, the sooner a moving pixel
 * stops blending with its history.
 *
 * Range: [0, 80]
 */
#ifndef SMAA_REPROJECTION_WEIGHT_SCALE
  #define SMAA_REPROJECTION_WEIGHT_SCALE 30.0
#endif

#ifndef SMAA_DECODE_VELOCITY
  #define SMAA_DECODE_VELOCITY(sample) sample.rg
#endif

uniform sampler2D uCurrentColorTexture;
uniform sampler2D uPreviousColorTexture;

#if SMAA_REPROJECTION
  uniform sampler2D uVelocityTexture;
#endif

varying vec2 vTexCoord0;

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


void main() {
  #if SMAA_REPROJECTION
    // Velocity is assumed to be calculated for motion blur, so we need to
    // inverse it for reprojection:
    vec2 velocity = -(SMAA_DECODE_VELOCITY(texture2D(uVelocityTexture, vTexCoord0))); // PointSampler

    // Fetch current pixel:
    vec4 current = SMAACompressColor(texture2D(uCurrentColorTexture, vTexCoord0)); // PointSampler

    // Reproject current coordinates and fetch previous pixel:
    vec4 previous = SMAACompressColor(texture2D(uPreviousColorTexture, vTexCoord0 + velocity)); // PointSampler

    // Attenuate the previous pixel if the velocity is different:
    float delta = abs(current.a * current.a - previous.a * previous.a) / 5.0;
    float weight = 0.5 * clamp(1.0 - sqrt(delta) * SMAA_REPROJECTION_WEIGHT_SCALE, 0.0, 1.0);

    // Blend the pixels according to the calculated weight:
    gl_FragColor = SMAAExpandColor(mix(current, previous, weight));
  #else
    // Just blend the pixels:
    vec4 current = SMAACompressColor(texture2D(uCurrentColorTexture, vTexCoord0)); // PointSampler
    vec4 previous = SMAACompressColor(texture2D(uPreviousColorTexture, vTexCoord0)); // PointSampler
    gl_FragColor = SMAAExpandColor(mix(current, previous, 0.5));
  #endif
}
