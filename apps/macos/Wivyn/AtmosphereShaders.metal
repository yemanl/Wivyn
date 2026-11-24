#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

// Optical shaders for Wivyn Desktop's warmth & atmosphere system.
// Every value is calibrated for 藤雾 (light) and 漆夜 (dark) so typography contrast never drops.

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

/// Smooth periodic weight around a target hour on a 24-hour clock.
static float hourWeight(float hour, float center, float radius) {
  float d = abs(hour - center);
  d = min(d, 24.0 - d);
  return 1.0 - smoothstep(0.0, radius, d);
}

/// Circadian ambient light projected onto Wivyn's StartPage & paper studio:
/// - Morning (05–10): a quiet slanted shaft of warm ivory daylight from the upper-right window with soft dust drift.
/// - Afternoon (11–16): pure cool wisteria mist, barely kissed by airy zenith light.
/// - Dusk (17–20): a subtle warm violet-amber afterglow grazing the upper sheet.
/// - Late night (21–04): a low brass desk-lamp warmth pooled smoothly along the top lacquer rim,
///   with fine, sparse asynchronous ivory motes breathing gently across the upper dark space.
[[ stitchable ]] half4 circadianPaper(
  float2 position,
  half4 color,
  float2 size,
  float hour,
  float time,
  float2 pointer,
  float dark,
  float strength
) {
  if (strength <= 0.001 || size.x <= 1.0 || size.y <= 1.0) {
    return color;
  }

  float2 uv = position / size;
  float aspect = size.x / max(size.y, 1.0);
  float2 p = float2((uv.x - 0.5) * aspect, uv.y);

  // Smooth phase weights across the 24h cycle.
  float wDawn = hourWeight(hour, 7.0, 3.8);
  float wNoon = hourWeight(hour, 13.8, 3.6);
  float wDusk = hourWeight(hour, 18.6, 2.9);
  float wNight = clamp(hourWeight(hour, 1.5, 4.9) + hourWeight(hour, 22.8, 3.1), 0.0, 1.0);
  float total = max(wDawn + wNoon + wDusk + wNight, 0.001);
  wDawn /= total;
  wNoon /= total;
  wDusk /= total;
  wNight /= total;

  float breath = 0.5 + 0.5 * sin(time * 0.48);
  float drift = atmoFbm(uv * float2(3.0, 2.2) + float2(time * 0.022, -time * 0.015));
  float fineGrain = (atmoHash(position * 0.75) - 0.5) * 0.0055; // eliminates 8-bit gradient banding on dark lacquer

  // Pointer candle/daylight parallax (gentle, velvety falloff).
  float2 ptr = clamp(pointer, float2(-0.5), float2(1.5));
  float ptrActive = step(0.0, pointer.x) * step(0.0, pointer.y);
  float ptrDist = length(float2((uv.x - ptr.x) * aspect, uv.y - ptr.y));
  float ptrPool = ptrActive * exp(-ptrDist * ptrDist * 4.6);

  // 1. Morning window shaft (soft organic diagonal, velvety curtain edge).
  float slant = (1.0 - uv.x) * 0.82 + uv.y * 0.62;
  float beam = exp(-pow((slant - 0.36) / 0.36, 2.0)) * (1.0 - smoothstep(0.56, 1.08, uv.y));
  float pane = 0.86 + 0.14 * sin((uv.x * 0.64 + uv.y * 0.44) * 9.0 + drift * 1.8);
  float morningMask = beam * pane * (0.88 + 0.12 * breath);

  // 2. Afternoon pure mist (whisper-light zenith air).
  float noonMask = exp(-uv.y * 2.4) * (0.68 + 0.32 * drift);

  // 3. Dusk amber-orchid rim (grazing upper-left horizon).
  float duskArch = exp(-pow((uv.x - 0.30) / 0.66, 2.0)) * exp(-uv.y * 2.0);
  float duskMask = duskArch * (0.82 + 0.18 * drift);

  // 4. Late-night desk lamp pool + silky top lacquer sheen.
  float2 lampOrigin = float2(0.48 + 0.04 * sin(time * 0.15), -0.10);
  float lampDist = length(float2((uv.x - lampOrigin.x) * aspect * 0.66, uv.y - lampOrigin.y));
  float lampPool = exp(-lampDist * lampDist * 2.15) * (0.91 + 0.09 * breath);
  float topLip = exp(-uv.y * 13.0) * exp(-pow((uv.x - 0.5) / 0.48, 2.0));

  // Fine, sparse ivory motes for late night (two subtle scales so it feels optical, never wallpaper-like).
  float moteGlow = 0.0;
  if (wNight > 0.05) {
    float2 grid = uv * float2(21.0 * aspect, 21.0);
    float2 cell = floor(grid);
    float2 local = fract(grid) - 0.5;
    float r1 = atmoHash(cell);
    float r2 = atmoHash(cell + 19.37);
    if (r1 > 0.895 && uv.y < 0.70) {
      float2 offset = (float2(r2, fract(r1 * 17.3)) - 0.5) * 0.56;
      offset.y += sin(time * (0.30 + r2 * 0.35) + r1 * 12.0) * 0.06;
      float d = length(local - offset);
      float twinkle = 0.22 + 0.78 * pow(0.5 + 0.5 * sin(time * (0.58 + r2 * 0.85) + r1 * 25.0), 2.4);
      float nearPtr = 1.0 + ptrPool * 0.95;
      float core = exp(-d * d * 145.0);
      float halo = exp(-d * d * 36.0) * 0.28;
      moteGlow = (core + halo) * twinkle * nearPtr * (1.0 - smoothstep(0.46, 0.70, uv.y));
    }
  }

  // Calibrated tints for light (藤雾) and dark (漆夜): visibly warm and atmospheric without softening ink contrast.
  float3 dawnTint  = dark > 0.5 ? float3(0.82, 0.78, 0.92) : float3(1.00, 0.935, 0.830);
  float3 noonTint  = dark > 0.5 ? float3(0.70, 0.64, 0.88) : float3(0.99, 0.955, 0.905);
  float3 duskTint  = dark > 0.5 ? float3(0.90, 0.63, 0.56) : float3(0.99, 0.865, 0.790);
  float3 nightLamp = dark > 0.5 ? float3(0.97, 0.81, 0.58) : float3(0.985, 0.930, 0.840);
  float3 moteTint  = dark > 0.5 ? float3(0.98, 0.91, 0.76) : float3(0.66, 0.54, 0.84);

  float3 outRgb = float3(color.rgb);

  float dawnAmt = wDawn * morningMask * (dark > 0.5 ? 0.16 : 0.48);
  float noonAmt = wNoon * noonMask * (dark > 0.5 ? 0.08 : 0.24);
  float duskAmt = wDusk * duskMask * (dark > 0.5 ? 0.20 : 0.44);
  float lampAmt = wNight * (lampPool * (dark > 0.5 ? 0.20 : 0.34) + topLip * (dark > 0.5 ? 0.24 : 0.18));
  float ptrAmt  = ptrPool * (dark > 0.5 ? 0.10 : 0.14);

  outRgb = mix(outRgb, dawnTint, clamp(dawnAmt * strength, 0.0, 0.56));
  outRgb = mix(outRgb, noonTint, clamp(noonAmt * strength, 0.0, 0.30));
  outRgb = mix(outRgb, duskTint, clamp(duskAmt * strength, 0.0, 0.48));
  outRgb = mix(outRgb, nightLamp, clamp(lampAmt * strength, 0.0, 0.38));

  float3 ptrTint = mix(mix(dawnTint, duskTint, wDusk), nightLamp, wNight);
  outRgb = mix(outRgb, ptrTint, clamp(ptrAmt * strength, 0.0, 0.20));

  outRgb += moteTint * (wNight * moteGlow * (dark > 0.5 ? 0.52 : 0.18) * strength);

  // Subtle corner vignette at late night to draw eyes calmly into the paper center.
  float vig = smoothstep(0.48, 1.18, length(p * float2(0.80, 0.94)));
  float nightDim = wNight * vig * (dark > 0.5 ? 0.16 : 0.035) * strength;
  outRgb *= (1.0 - nightDim);
  outRgb += fineGrain * strength;

  return half4(half3(clamp(outRgb, 0.0, 1.0)), color.a);
}

/// Zero-tick window-side sky glaze for reading views (Transcript / Mind):
/// projects a genuinely perceptible, velvety slanted daylight / dusk / desk-lamp warmth across the upper 320pt
/// of the paper sheet while keeping body ink contrast pristine.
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
  float wDawn = hourWeight(hour, 7.0, 3.8);
  float wNoon = hourWeight(hour, 13.8, 3.6);
  float wDusk = hourWeight(hour, 18.6, 2.9);
  float wNight = clamp(hourWeight(hour, 1.5, 4.9) + hourWeight(hour, 22.8, 3.1), 0.0, 1.0);
  float total = max(wDawn + wNoon + wDusk + wNight, 0.001);
  wDawn /= total; wNoon /= total; wDusk /= total; wNight /= total;

  float yFalloff = pow(1.0 - clamp(uv.y, 0.0, 1.0), 1.75);
  // Slanted upper-right window sunbeam for morning/afternoon, warm arch for dusk/night lamp.
  float slant = (1.0 - uv.x) * 0.78 + uv.y * 0.58;
  float sunbeam = exp(-pow((slant - 0.24) / 0.44, 2.0)) * yFalloff;
  float lampArch = exp(-pow((uv.x - 0.5) / 0.56, 2.0)) * yFalloff;
  float topLip = exp(-uv.y * 10.5) * exp(-pow((uv.x - 0.5) / 0.54, 2.0));
  float fineGrain = (atmoHash(position * 0.75) - 0.5) * 0.004;

  float3 dawnTint  = dark > 0.5 ? float3(0.82, 0.76, 0.90) : float3(1.00, 0.925, 0.815);
  float3 noonTint  = dark > 0.5 ? float3(0.70, 0.64, 0.88) : float3(0.99, 0.955, 0.905);
  float3 duskTint  = dark > 0.5 ? float3(0.92, 0.62, 0.55) : float3(0.99, 0.865, 0.785);
  float3 nightTint = dark > 0.5 ? float3(0.97, 0.80, 0.56) : float3(0.985, 0.930, 0.840);

  float3 outRgb = float3(color.rgb);
  outRgb = mix(outRgb, dawnTint,  clamp(wDawn  * (sunbeam * (dark > 0.5 ? 0.16 : 0.48) + topLip * (dark > 0.5 ? 0.14 : 0.20)) * strength, 0.0, 0.52));
  outRgb = mix(outRgb, noonTint,  clamp(wNoon  * (sunbeam * (dark > 0.5 ? 0.08 : 0.26) + topLip * (dark > 0.5 ? 0.08 : 0.14)) * strength, 0.0, 0.30));
  outRgb = mix(outRgb, duskTint,  clamp(wDusk  * (lampArch * (dark > 0.5 ? 0.20 : 0.44) + topLip * (dark > 0.5 ? 0.18 : 0.22)) * strength, 0.0, 0.48));
  outRgb = mix(outRgb, nightTint, clamp(wNight * (lampArch * (dark > 0.5 ? 0.19 : 0.36) + topLip * (dark > 0.5 ? 0.22 : 0.18)) * strength, 0.0, 0.38));

  outRgb += fineGrain * strength;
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
  float wave = atmoFbm(float2(uv.x * 3.4 + time * 0.07, uv.y * 2.2 - time * 0.05));

  // Curtain sweeps gently from top (y = 0) down past y = 1.
  float edge = progress * 1.45 - 0.18 + (wave - 0.5) * 0.24;
  float cover = 1.0 - smoothstep(edge - 0.22, edge + 0.06, uv.y);

  // Deep lacquer sleep ground with a calm lunar breathing pool in the middle.
  float2 center = float2(0.5, 0.46);
  float d = length(float2((uv.x - center.x) * aspect, uv.y - center.y));
  float breath = 0.5 + 0.5 * sin(time * 1.05);
  float moonPool = exp(-d * d * (3.4 - 0.45 * breath)) * progress;

  float3 veilBase = dark > 0.5 ? float3(0.065, 0.059, 0.096) : float3(0.140, 0.128, 0.200);
  float3 lunarTint = float3(0.76, 0.70, 0.92);
  float3 warmHeart = float3(0.96, 0.87, 0.73);

  float3 sleepColor = veilBase
    + lunarTint * (moonPool * 0.25)
    + warmHeart * (exp(-d * d * 11.5) * progress * (0.13 + 0.06 * breath));

  // Subtle ribbon of mist along the descending hem.
  float hem = exp(-pow((uv.y - edge) / 0.08, 2.0)) * sin(progress * 3.14159);
  sleepColor += lunarTint * (hem * 0.16);
  sleepColor = clamp(sleepColor, 0.0, 1.0);

  float alpha = clamp(cover * (dark > 0.5 ? 0.92 : 0.86) * smoothstep(0.0, 0.18, progress), 0.0, 0.94);
  // Premultiplied RGBA for SwiftUI colorEffect overlay blending.
  return half4(half3(sleepColor * alpha), half(alpha));
}
