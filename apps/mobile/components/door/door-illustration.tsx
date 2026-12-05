import { useThemeColors } from '@fit/ui-mobile';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';

export function DoorIllustration({
  size = 200,
  opened = false,
  testID,
}: {
  size?: number;
  opened?: boolean;
  testID?: string;
}) {
  const colors = useThemeColors();
  const signal = opened ? colors.success : colors.accent;

  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 200 200"
      testID={testID}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      {/* A quiet backdrop keeps the hardware legible on either sheet surface. */}
      <Circle cx={102} cy={99} r={81} fill={colors.backgroundMuted} />
      <Path
        d="M32 166 Q100 181 170 166"
        fill="none"
        stroke={colors.border}
        strokeWidth={2}
        strokeLinecap="round"
      />

      {/* Reader post and the turnstile body. */}
      <Path
        d="M116 78 L151 78 L151 161 Q134 169 116 161 Z"
        fill={colors.backgroundSurface}
        stroke={colors.border}
        strokeWidth={2}
      />
      <Path d="M137 79 L151 78 L151 161 Q144 164 137 165 Z" fill={colors.border} opacity={0.55} />
      <Path
        d="M113 78 L122 68 L154 68 L151 78 Z"
        fill={colors.backgroundBody}
        stroke={colors.border}
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <Rect x={124} y={71} width={21} height={5} rx={2.5} fill={signal} />
      <Path d="M120 144 L147 144" stroke={colors.border} strokeWidth={2} strokeLinecap="round" />

      {/* The arm pivots at the same point in both states. */}
      <G stroke={colors.textSecondary} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round">
        <Path d={opened ? 'M119 102 L143 91' : 'M119 102 L78 102'} />
        <Path d="M119 102 L139 119" />
        <Path d="M119 102 L113 127" />
      </G>
      <Circle
        cx={119}
        cy={102}
        r={8}
        fill={colors.backgroundSurface}
        stroke={colors.textSecondary}
        strokeWidth={2}
      />
      <Circle cx={119} cy={102} r={3} fill={signal} />

      {/* Phone in the foreground, angled toward the reader. */}
      <G rotation={-12} origin="65,128">
        <Rect x={42} y={91} width={47} height={78} rx={10} fill={colors.textPrimary} />
        <Rect x={46} y={96} width={39} height={67} rx={6} fill={colors.backgroundSurface} />
        <Path d="M57 100 L73 100" stroke={colors.border} strokeWidth={3} strokeLinecap="round" />
        <Circle cx={65.5} cy={127} r={13} fill={signal} opacity={0.18} />
        {opened ? (
          <Path
            d="M60 127 L64 131 L72 122"
            fill="none"
            stroke={colors.success}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <G stroke={colors.accent} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <Path d="M62 125 L62 122 A3.5 3.5 0 0 1 69 122 L69 125" fill="none" />
            <Rect x={60} y={125} width={11} height={8} rx={2} fill={colors.accent} />
          </G>
        )}
        <Path d="M60 157 L71 157" stroke={colors.border} strokeWidth={2} strokeLinecap="round" />
      </G>

      {/* Short contactless signal; success adds a separate confirmation. */}
      <Path
        d="M89 69 Q98 74 99 84 M94 59 Q109 66 111 82"
        fill="none"
        stroke={signal}
        strokeWidth={3}
        strokeLinecap="round"
      />
      {opened ? (
        <G>
          <Circle cx={154} cy={48} r={13} fill={colors.success} />
          <Path
            d="M148 48 L152 52 L160 43"
            fill="none"
            stroke={colors.backgroundSurface}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </G>
      ) : null}
    </Svg>
  );
}
