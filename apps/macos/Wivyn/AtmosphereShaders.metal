#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

// Master-calibrated optical shaders for Wivyn Desktop.
// Strict palette discipline: stays faithfully inside 藤雾 (pearl wisteria mist) and 漆夜 (deep violet-black lacquer).
// Zero yellow paper washes, zero gray hover blobs, zero muddy banding.

static float atmoHash(float2 p) {
  p = fract(p * float2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

static float atmoNoise(float2 p) {
  float2 i = floor(p);
  float2 f = fract(p);
  float2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(atmoHash(i), atmoHash(i + float2(1.0, 0.0)), u.x),
    mix(atmoHash(i + float2(0.0, 1.0)), atmoHash(i + float2(1.0, 1.0)), u.x),
    u.y
  );
}

static float atmoFbm(float2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * atmoNoise(p);
    p = p * 2.02 + float2(3.1, 5.7);
    a *= 0.5;
  }
  return v;
}

static float hourWeight(float hour, float center, float radius) {
  float d = abs(hour - center);
  d = min(d, 24.0 - d);
  return 1.0 - smoothstep(0.0, radius, d);
}

/// Pure, restrained StartPage paper optics:
/// - Preserves 100% of 藤雾's crisp pale violet-white paper and 漆夜's deep mirror-like lacquer.
/// - Light mode: a whisper of pearlescent zenith air along the upper 18% of the sheet (never yellow).
/// - Dark mode: razor-fine maki-e (lacquer dust) micro-motes quietly breathing inside the upper wisteria canopy,
///   with a subtle pearlescent zenith sheen along the very top edge. Pointer interaction is left solely to Wisteria.swift.
[[ stitchable ]] half4 circadianPaper(
  float2 position,
  half4 color,
  float2 size,
  float hour,
  float time,
  float dark,
  float strength
) {
  if (strength <= 0.001 || size.x <= 1.0 || size.y <= 1.0) {
    return color;
  }

  float2 uv = position / size;
  float aspect = size.x / max(size.y, 1.0);
  float breath = 0.5 + 0.5 * sin(time * 0.42);
  float fineGrain = (atmoHash(position * 0.75) - 0.5) * 0.003;

  // Time-of-day modulation stays purely within pearl-white / wisteria / cool-moonlight tones.
  float wDawn = hourWeight(hour, 7.0, 3.6);
  float wDusk = hourWeight(hour, 18.6, 3.0);
  float wNight = clamp(hourWeight(hour, 1.5, 4.8) + hourWeight(hour, 22.8, 3.2), 0.0, 1.0);

  // Subtle top zenith light hugging only the upper crest of the sheet (zero muddy mid-screen wash).
  float crest = exp(-pow((uv.x - 0.5) / 0.48, 2.0)) * exp(-uv.y * 5.2);
  float topHair = exp(-uv.y * 28.0) * exp(-pow((uv.x - 0.5) / 0.42, 2.0));

  float3 outRgb = float3(color.rgb);

  if (dark > 0.5) {
    // Deep lacquer night: keep the ground pitch-violet; only lift a razor-subtle moonlit pearl sheen at the very top crest.
    float3 moonPearl = mix(float3(0.66, 0.58, 0.90), float3(0.84, 0.80, 0.94), 0.45 + 0.35 * wNight);
    float3 duskRoseWisteria = float3(0.76, 0.58, 0.84);
    float3 sheenTint = mix(moonPearl, duskRoseWisteria, wDusk * 0.45);
    float crestAmt = (crest * (0.045 + 0.015 * breath) + topHair * 0.085) * strength;
    outRgb = mix(outRgb, sheenTint, clamp(crestAmt, 0.0, 0.14));

    // Ultra-fine lacquer-dust motes (sharp 1–1.5pt pinpoints, never hazy gray clouds), only in the upper canopy.
    float canopy = 1.0 - smoothstep(0.36, 0.62, uv.y);
    if (canopy > 0.001) {
      float2 grid = uv * float2(26.0 * aspect, 26.0);
      float2 cell = floor(grid);
      float2 local = fract(grid) - 0.5;
      float r1 = atmoHash(cell);
      float r2 = atmoHash(cell + 31.17);
      // Night reveals slightly more pinpoints; daytime keeps them sparse and quiet.
      float threshold = mix(0.955, 0.918, wNight);
      if (r1 > threshold) {
        float2 offset = (float2(r2, fract(r1 * 23.7)) - 0.5) * 0.62;
        offset.y += sin(time * (0.28 + r2 * 0.32) + r1 * 17.0) * 0.05;
        float d = length(local - offset);
        float twinkle = 0.15 + 0.85 * pow(0.5 + 0.5 * sin(time * (0.52 + r2 * 0.72) + r1 * 29.0), 3.0);
        // Pinpoint core + whisper-tight micro halo (no gray fog!).
        float speck = exp(-d * d * 420.0) * 0.9 + exp(-d * d * 95.0) * 0.16;
        float3 speckTint = mix(float3(0.86, 0.82, 0.98), float3(0.95, 0.91, 0.86), r2 * 0.55);
        outRgb += speckTint * (speck * twinkle * canopy * 0.55 * strength);
      }
    }
  } else {
    // Light 藤雾: keep the pure pale wisteria paper untinted; only add airy pearlescent luminance near the top crest.
    float3 pearlAir = mix(float3(0.995, 0.990, 1.000), float3(0.995, 0.982, 0.998), wDusk * 0.5 + wDawn * 0.3);
    float crestAmt = (crest * 0.30 + topHair * 0.45) * strength;
    outRgb = mix(outRgb, pearlAir, clamp(crestAmt, 0.0, 0.45));
  }

  outRgb += fineGrain * strength;
  return half4(half3(clamp(outRgb, 0.0, 1.0)), color.a);
}

/// Ultra-subtle zenith polish for reading views (Transcript / Mind):
/// strictly inside the wisteria-pearl family, confined to the top 96pt so the reading page stays museum-clean.
[[ stitchable ]] half4 circadianReadingGlaze(
  float2 position,
  half4 color,
  float2 size,
  float hour,
  float dark,
  float strength
) {
  if (strength <= 0.001 || size.x <= 1.0 || size.y <= 1.0) {
    return color;
  }
  float2 uv = position / size;
  float wDusk = hourWeight(hour, 18.6, 3.0);
  float wNight = clamp(hourWeight(hour, 1.5, 4.8) + hourWeight(hour, 22.8, 3.2), 0.0, 1.0);

  float arch = exp(-pow((uv.x - 0.5) / 0.46, 2.0)) * pow(1.0 - clamp(uv.y, 0.0, 1.0), 3.0);
  float lip = exp(-uv.y * 18.0) * exp(-pow((uv.x - 0.5) / 0.40, 2.0));

  float3 outRgb = float3(color.rgb);
  if (dark > 0.5) {
    float3 tint = mix(float3(0.68, 0.60, 0.90), float3(0.82, 0.78, 0.94), 0.35 + 0.35 * wNight);
    tint = mix(tint, float3(0.78, 0.60, 0.84), wDusk * 0.35);
    float amt = (arch * 0.042 + lip * 0.075) * strength;
    outRgb = mix(outRgb, tint, clamp(amt, 0.0, 0.12));
  } else {
    float3 tint = float3(0.996, 0.992, 1.000);
    float amt = (arch * 0.28 + lip * 0.42) * strength;
    outRgb = mix(outRgb, tint, clamp(amt, 0.0, 0.42));
  }

  return half4(half3(clamp(outRgb, 0.0, 1.0)), color.a);
}

/// Soft optical veil rendered onto a dedicated overlay Rectangle above MindPage during the "睡一觉" ritual.
/// Outputs premultiplied alpha so the underlying native ScrollViews are never rasterized offscreen.
[[ stitchable ]] half4 sleepCurtain(
  float2 position,
  half4 color,
  float2 size,
  float progress,
  float time,
  float dark
) {
  if (progress <= 0.001 || size.x <= 1.0 || size.y <= 1.0) {
    return half4(0.0, 0.0, 0.0, 0.0);
  }

  float2 uv = position / size;
  float aspect = size.x / max(size.y, 1.0);
  float wave = atmoFbm(float2(uv.x * 3.2 + time * 0.06, uv.y * 2.0 - time * 0.04));

  float edge = progress * 1.45 - 0.18 + (wave - 0.5) * 0.22;
  float cover = 1.0 - smoothstep(edge - 0.22, edge + 0.06, uv.y);

  float2 center = float2(0.5, 0.46);
  float d = length(float2((uv.x - center.x) * aspect, uv.y - center.y));
  float breath = 0.5 + 0.5 * sin(time * 0.95);
  float moonPool = exp(-d * d * (3.6 - 0.45 * breath)) * progress;

  float3 veilBase = dark > 0.5 ? float3(0.065, 0.058, 0.100) : float3(0.145, 0.130, 0.215);
  float3 lunarTint = float3(0.74, 0.66, 0.94);
  float3 pearlHeart = float3(0.92, 0.90, 0.98);

  float3 sleepColor = veilBase
    + lunarTint * (moonPool * 0.22)
    + pearlHeart * (exp(-d * d * 12.0) * progress * (0.10 + 0.05 * breath));

  float hem = exp(-pow((uv.y - edge) / 0.075, 2.0)) * sin(progress * 3.14159);
  sleepColor += lunarTint * (hem * 0.15);
  sleepColor = clamp(sleepColor, 0.0, 1.0);

  float alpha = clamp(cover * (dark > 0.5 ? 0.91 : 0.85) * smoothstep(0.0, 0.18, progress), 0.0, 0.93);
  return half4(half3(sleepColor * alpha), half(alpha));
}
