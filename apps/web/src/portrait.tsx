import { useId } from 'react'
import type { Appearance } from '../../../packages/shared/staff.js'
export function Portrait({ appearance: a, seat }: { appearance: Appearance; seat: string }) {
  const uid = useId()
  const skin = ['#f9be91', '#bd774f', '#ffd1a9'][(Number(seat) - 1) % 3] ?? '#f9be91'
  const { hair, hairColor, outfit, clothesColor } = a
  return (
    <svg className="crew-portrait" viewBox="0 0 160 160" aria-hidden="true">
      <defs>
        <linearGradient id={uid + '-light'} x1="0" y1="0" x2=".35" y2="1">
          <stop stopColor="#fff" stopOpacity=".25" />
          <stop offset=".55" stopOpacity="0" />
          <stop offset="1" stopColor="#251829" stopOpacity=".18" />
        </linearGradient>
        <clipPath id={uid + '-crop'}>
          <rect width="160" height="160" rx="80" />
        </clipPath>
      </defs>
      <g clipPath={'url(#' + uid + '-crop)'}>
        <rect width="160" height="160" fill={clothesColor} opacity=".14" />
        <path d="M15 147Q65 95 142 118L147 165H12Z" fill="#fff" opacity=".34" />
        <path
          d={
            hair === 'bob'
              ? 'M39 78C20 41 54 26 80 26S138 42 121 83L123 115H37Z'
              : 'M38 82C21 42 54 26 80 26S134 44 122 82L112 89H48Z'
          }
          fill={hairColor}
        />
        {hair === 'bun' && (
          <g>
            <circle cx="88" cy="26" r="23" fill={hairColor} />
            <path
              d="M72 15q6-8 17-5"
              stroke="white"
              strokeOpacity=".2"
              strokeWidth="5"
              fill="none"
              strokeLinecap="round"
            />
            <path d="M67 29q19-4 41 2" stroke="#f6ab38" strokeWidth="5" fill="none" />
          </g>
        )}
        {outfit === 'hoodie' && <rect x="31" y="104" width="98" height="43" rx="22" fill={clothesColor} />}
        <path d="M24 166Q27 116 70 113H90Q134 116 136 166" fill={clothesColor} />
        <path d="M24 166Q27 116 70 113H90Q134 116 136 166" fill={'url(#' + uid + '-light)'} />
        <rect x="69" y="99" width="22" height="31" rx="11" fill={skin} />
        {outfit === 'shirt' ? (
          <path d="M54 113L68 110 80 128 92 110 106 113 95 138 80 129 65 138Z" fill="#fffdf4" />
        ) : outfit === 'hoodie' ? (
          <g stroke="#fffdf4" strokeWidth="3" fill="none" strokeLinecap="round">
            <path d="M44 112Q78 150 116 112M70 130V151M90 130V145" />
          </g>
        ) : (
          <g>
            <path d="M60 113H100L92 162H69Z" fill="#fff9df" />
            <path d="M62 111L76 154 52 125Z M98 111L84 154 108 125Z" fill="#142c3b" opacity=".25" />
          </g>
        )}
        <circle cx="40" cy="80" r="10" fill={skin} />
        <circle cx="120" cy="80" r="10" fill={skin} />
        <rect x="40" y="33" width="80" height="85" rx="37" fill={skin} />
        <path d="M40 80Q40 118 80 118T120 80V76H40Z" fill={'url(#' + uid + '-light)'} />
        <path
          d="M34 79Q23 24 80 23Q135 22 126 78L116 65Q111 59 99 46Q81 65 57 59Q50 67 43 75Z"
          fill={hairColor}
        />
        {hair === 'curl' &&
          [0, 1, 2, 3, 4, 5, 6].map((i) => (
            <circle
              key={i}
              cx={41 + i * 13}
              cy={35 + Math.pow(i - 3, 2) * 2.5}
              r={13 + (i % 2) * 4}
              fill={hairColor}
            />
          ))}
        {hair === 'short' && <path d="M54 41L47 23Q75 29 80 13L93 38Z" fill={hairColor} />}
        {hair === 'bob' && (
          <path d="M43 48Q27 70 33 107L50 108 47 61H110L110 108 129 107Q134 70 119 47Z" fill={hairColor} />
        )}
        <path
          d="M54 42Q62 33 77 32"
          stroke="white"
          strokeOpacity=".17"
          strokeWidth="5"
          strokeLinecap="round"
          fill="none"
        />
        {[63, 97].map((x) => (
          <g key={x}>
            <ellipse cx={x} cy="81" rx="4.4" ry="5.7" fill="#30212a" />
            <circle cx={x + 1} cy="79" r="1.5" fill="white" />
            <ellipse cx={x < 80 ? 55 : 105} cy="92" rx="7" ry="3.7" fill="#de735e" opacity=".54" />
          </g>
        ))}
        <path
          d="M73 97Q80 103 87 97"
          stroke="#713834"
          strokeWidth="2.5"
          strokeLinecap="round"
          fill="none"
        />
      </g>
    </svg>
  )
}
