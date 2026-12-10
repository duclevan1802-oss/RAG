// Biểu tượng logo chính thức của VIT AI (con vịt nét đơn tích hợp chữ D), tự thích ứng theo màu giao diện.

interface Props {
  size?: number;
  className?: string;
}

export default function BrandLogo({ size = 24, className }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="28 38 200 180"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <g stroke="currentColor" strokeWidth="8.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M 140 72 C 146 56, 162 48, 176 54 C 186 58, 191 67, 190 77 C 200 79, 210 78, 218 75 C 214 86, 202 92, 188 92" />
        <path d="M 138 76 C 134 72, 136 66, 141 68" strokeWidth="7" />
        <path d="M 138 76 C 142 86, 152 98, 154 114 C 156 138, 138 158, 108 160 C 76 162, 46 152, 38 126 C 56 132, 74 122, 94 114 C 116 105, 138 104, 158 110 C 182 118, 194 138, 188 160 C 182 182, 156 194, 128 198 C 122 199, 118 204, 115 208 C 112 204, 109 199, 104 198 C 94 196, 88 186, 87 166 C 86 146, 89 128, 93 115" />
      </g>
      <circle cx="176" cy="69" r="4.5" fill="currentColor" />
    </svg>
  );
}
