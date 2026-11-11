#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

// The wisteria ink sealed in the two ends of the conversation title (ConversationTitle.swift).

static float hash(float2 p) {
  p = fract(p * float2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

static float noise(float2 p) {
  float2 i = floor(p), f = fract(p);
  float2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + float2(1, 0)), u.x), mix(hash(i + float2(0, 1)), hash(i + float2(1, 1)), u.x), u.y);
}

static float fbm(float2 p) {
  float value = 0.0, amplitude = 0.5;
  for (int octave = 0; octave < 5; octave++) {
    value += amplitude * noise(p);
    p = p * 2.03 + float2(1.7, 9.2);
    amplitude *= 0.5;
  }
  return value;
}

/// `phase` is the mist's own clock: it only runs while the title is moving, so the ink never jumps when it resumes.
/// `stir` lets the ink reach further in and curl (thinking), `flow` sends a stream along the inner rim from left to
/// right (replying), `grey` drains its colour (a failed run).
[[ stitchable ]] half4 titleMist(float2 position, half4 color, float2 size, float phase, float stir, float flow, float grey, float strength, half4 ink, half4 glow) {
  float height = size.y;
  float2 uv = position / height;
  float width = size.x / height;
  float fromLeft = uv.x, fromRight = width - uv.x;
  float end = min(fromLeft, fromRight);
  // Mirrored, so each end curls inward on its own.
  float2 p = float2(end, uv.y + (fromLeft < fromRight ? 0.0 : 7.3)) * 2.4;

  float t = phase * 0.16;
  float2 warp = float2(fbm(p + float2(0.0, t)), fbm(p + float2(5.2, -t * 0.8)));
  float n = fbm(p + 1.9 * warp + float2(-t * 0.7, t * 0.2));

  // Sealed: the ink lives within about a height of each end, a little further when stirred. Its inner edge is torn
  // by the noise, so it ends in wisps rather than a line.
  float torn = end + (n - 0.5) * 0.9;
  float seal = 1.0 - smoothstep(0.05, 0.95 + 0.4 * stir, torn);
  float mist = seal * smoothstep(0.34, 0.82, n + 0.22 * seal);

  // The stream keeps to the rim, leaving the middle of the line clear for the words.
  float rim = min(uv.y, 1.0 - uv.y);
  float band = 1.0 - smoothstep(0.04, 0.24, rim + (warp.y - 0.5) * 0.12);
  float stream = fbm(float2(uv.x * 1.3 - phase * 0.55, uv.y * 3.2 + warp.x));
  mist = max(mist, flow * band * smoothstep(0.44, 0.8, stream));

  // Light gathers in a thin crescent along each curved end, and in one faint glint inside it.
  float crescent = exp(-pow(end / 0.2, 2.0)) * (0.5 + 0.5 * n);
  float2 glintAt = float2(0.95 + 0.06 * sin(phase * 0.7), 0.45);
  float glint = exp(-length((float2(end, uv.y) - glintAt) / float2(0.09, 0.07)) * 2.0) * (0.55 + 0.45 * sin(phase * 1.3 + (fromLeft < fromRight ? 0.0 : 2.1)));
  half3 tone = mix(ink.rgb, glow.rgb, half(saturate(crescent * 1.4 + 0.5 * mist * mist)));
  tone = mix(tone, glow.rgb, half(saturate(glint)));
  half luma = dot(tone, half3(0.30, 0.59, 0.11));
  tone = mix(tone, half3(luma), half(grey));

  float alpha = saturate((mist * 0.95 + crescent * 0.45 + glint * 0.9 * seal) * strength);
  return half4(mix(color.rgb, tone * color.a, half(alpha)), color.a);
}
