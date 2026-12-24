import katex from 'katex';
import { escapeHtml } from './dom.js';

const MATH_TOKEN_RE =
  /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\\begin\{(equation\*?|align\*?|aligned|gather\*?|bmatrix|pmatrix|matrix|cases)\}[\s\S]+?\\end\{\2\}|\$(?!\s)(?:\\.|[^$\n])+?(?<!\s)\$)/g;

const GREEK_AND_SYMBOLS = [
  [/\\rightleftharpoons/g, '⇌'],
  [/\\Leftrightarrow/g, '⇔'],
  [/\\leftrightarrow/g, '↔'],
  [/\\Rightarrow/g, '⇒'],
  [/\\rightarrow|\\to\b/g, '→'],
  [/\\leftarrow/g, '←'],
  [/\\varepsilon|\\epsilon/g, 'ε'],
  [/\\varphi|\\phi/g, 'φ'],
  [/\\vartheta|\\theta/g, 'θ'],
  [/\\alpha/g, 'α'],
  [/\\beta/g, 'β'],
  [/\\gamma/g, 'γ'],
  [/\\Gamma/g, 'Γ'],
  [/\\delta/g, 'δ'],
  [/\\Delta/g, 'Δ'],
  [/\\zeta/g, 'ζ'],
  [/\\eta/g, 'η'],
  [/\\kappa/g, 'κ'],
  [/\\lambda/g, 'λ'],
  [/\\Lambda/g, 'Λ'],
  [/\\mu/g, 'μ'],
  [/\\nu/g, 'ν'],
  [/\\xi/g, 'ξ'],
  [/\\pi/g, 'π'],
  [/\\Pi/g, 'Π'],
  [/\\rho/g, 'ρ'],
  [/\\sigma/g, 'σ'],
  [/\\Sigma/g, 'Σ'],
  [/\\tau/g, 'τ'],
  [/\\omega/g, 'ω'],
  [/\\Omega/g, 'Ω'],
  [/\\psi/g, 'ψ'],
  [/\\Psi/g, 'Ψ'],
  [/\\times/g, '×'],
  [/\\cdot/g, '·'],
  [/\\div/g, '÷'],
  [/\\pm/g, '±'],
  [/\\mp/g, '∓'],
  [/\\leq|\\le\b/g, '≤'],
  [/\\geq|\\ge\b/g, '≥'],
  [/\\neq|\\ne\b/g, '≠'],
  [/\\approx/g, '≈'],
  [/\\equiv/g, '≡'],
  [/\\propto/g, '∝'],
  [/\\infty/g, '∞'],
  [/\\sum/g, '∑'],
  [/\\prod/g, '∏'],
  [/\\int/g, '∫'],
  [/\\oint/g, '∮'],
  [/\\partial/g, '∂'],
  [/\\nabla/g, '∇'],
  [/\\forall/g, '∀'],
  [/\\exists/g, '∃'],
  [/\\in\b/g, '∈'],
  [/\\notin/g, '∉'],
  [/\\subset/g, '⊂'],
  [/\\subseteq/g, '⊆'],
  [/\\cup/g, '∪'],
  [/\\cap/g, '∩'],
  [/\\perp/g, '⊥'],
  [/\\parallel/g, '∥'],
  [/\\angle/g, '∠'],
  [/\\circ/g, '°'],
  [/\\degree/g, '°'],
  [/\\dots|\\cdots|\\ldots/g, '…'],
];

const SUP_MAP = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
  '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  n: 'ⁿ', i: 'ⁱ',
};

const SUB_MAP = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
  '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
  i: 'ᵢ', n: 'ₙ', k: 'ₖ', x: 'ₓ',
};

function isLikelyCurrency(inner) {
  const trimmed = inner.trim();
  // Pure money values like $50, $19.99, $1,200 (no math operators, exponents, subscripts, or backslashes)
  return /^\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|million|billion|usd|inr|eur))?$/i.test(trimmed);
}

function renderKatex(expr, displayMode) {
  try {
    const html = katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      output: 'htmlAndMathml',
    });
    return displayMode
      ? `<div class="math-block">${html}</div>`
      : `<span class="math-inline">${html}</span>`;
  } catch {
    return escapeHtml(displayMode ? `$$${expr}$$` : `$${expr}$`);
  }
}

function renderInlineMarkdown(plain) {
  let html = escapeHtml(plain);
  html = html.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>');
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return html;
}

/**
 * Safely converts text with LaTeX equations ($...$, $$...$$, \(...\), \[...\], \begin{...})
 * and lightweight inline markdown (**bold**, `code`) into sanitized KaTeX-rendered HTML.
 */
export function renderMathHtml(rawText) {
  const input = String(rawText ?? '');
  if (!input) return '';

  let out = '';
  let lastIndex = 0;

  for (const match of input.matchAll(MATH_TOKEN_RE)) {
    const token = match[0];
    const index = match.index ?? 0;

    if (index > lastIndex) {
      out += renderInlineMarkdown(input.slice(lastIndex, index));
    }

    if (token.startsWith('$$') && token.endsWith('$$')) {
      out += renderKatex(token.slice(2, -2), true);
    } else if (token.startsWith('\\[') && token.endsWith('\\]')) {
      out += renderKatex(token.slice(2, -2), true);
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      out += renderKatex(token.slice(2, -2), false);
    } else if (token.startsWith('\\begin{')) {
      out += renderKatex(token, true);
    } else if (token.startsWith('$') && token.endsWith('$')) {
      const inner = token.slice(1, -1);
      if (isLikelyCurrency(inner)) {
        out += renderInlineMarkdown(token);
      } else {
        out += renderKatex(inner, false);
      }
    } else {
      out += renderInlineMarkdown(token);
    }

    lastIndex = index + token.length;
  }

  if (lastIndex < input.length) {
    out += renderInlineMarkdown(input.slice(lastIndex));
  }

  return out;
}

function replaceLatexMathSnippet(expr) {
  let s = String(expr || '').trim();
  s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '');
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, '$1');

  // Iteratively simplify nested \frac{a}{b} and \sqrt{x}
  for (let pass = 0; pass < 3; pass += 1) {
    s = s.replace(/\\d?frac\{([^{}]+)\}\{([^{}]+)\}/g, (_, a, b) => {
      const num = a.trim().includes(' ') || a.trim().includes('+') || a.trim().includes('-') ? `(${a.trim()})` : a.trim();
      const den = b.trim().includes(' ') || b.trim().includes('+') || b.trim().includes('-') ? `(${b.trim()})` : b.trim();
      return `${num}/${den}`;
    });
    s = s.replace(/\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g, '$1√($2)');
    s = s.replace(/\\sqrt\{([^{}]+)\}/g, '√($1)');
  }

  for (const [pattern, replacement] of GREEK_AND_SYMBOLS) {
    s = s.replace(pattern, replacement);
  }

  // Convert simple superscripts & subscripts to Unicode
  s = s.replace(/\^\{([0-9+\-=()ni]+)\}/g, (_, grp) => [...grp].map((ch) => SUP_MAP[ch] || ch).join(''));
  s = s.replace(/\^([0-9ni])/g, (_, ch) => SUP_MAP[ch] || `^${ch}`);
  s = s.replace(/_\{([0-9+\-=()inkx]+)\}/g, (_, grp) => [...grp].map((ch) => SUB_MAP[ch] || ch).join(''));
  s = s.replace(/_([0-9inkx])/g, (_, ch) => SUB_MAP[ch] || `_${ch}`);

  // Clean remaining TeX whitespace/braces
  s = s.replace(/\\,|\\;|\\:|\\!/g, ' ');
  s = s.replace(/\\\\/g, '; ');
  s = s.replace(/[{}]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/**
 * Converts LaTeX equations into readable mathematical Unicode text for Canvas2D & SVG exports.
 */
export function formatMathForCanvas(rawText) {
  const input = String(rawText ?? '');
  if (!input) return '';

  return input
    .replace(MATH_TOKEN_RE, (token) => {
      if (token.startsWith('$$') && token.endsWith('$$')) return replaceLatexMathSnippet(token.slice(2, -2));
      if (token.startsWith('\\[') && token.endsWith('\\]')) return replaceLatexMathSnippet(token.slice(2, -2));
      if (token.startsWith('\\(') && token.endsWith('\\)')) return replaceLatexMathSnippet(token.slice(2, -2));
      if (token.startsWith('\\begin{')) return replaceLatexMathSnippet(token);
      if (token.startsWith('$') && token.endsWith('$')) {
        const inner = token.slice(1, -1);
        return isLikelyCurrency(inner) ? token : replaceLatexMathSnippet(inner);
      }
      return token;
    })
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Converts LaTeX math symbols and equations into natural spoken phrases for TTS narration.
 */
export function equationToSpokenText(rawText) {
  const readable = formatMathForCanvas(rawText);
  return readable
    .replace(/²/g, ' squared')
    .replace(/³/g, ' cubed')
    .replace(/√\(([^)]+)\)/g, 'square root of $1')
    .replace(/=/g, ' equals ')
    .replace(/≠/g, ' is not equal to ')
    .replace(/≈/g, ' is approximately ')
    .replace(/≤/g, ' is less than or equal to ')
    .replace(/≥/g, ' is greater than or equal to ')
    .replace(/±/g, ' plus or minus ')
    .replace(/→|⇒/g, ' yields ')
    .replace(/⇌/g, ' in equilibrium with ')
    .replace(/∞/g, ' infinity ')
    .replace(/∑/g, ' sum of ')
    .replace(/∫/g, ' integral of ')
    .replace(/Δ/g, ' delta ')
    .replace(/π/g, ' pi ')
    .replace(/θ/g, ' theta ')
    .replace(/λ/g, ' lambda ')
    .replace(/μ/g, ' mu ')
    .replace(/σ/g, ' sigma ')
    .replace(/ω/g, ' omega ')
    .replace(/×/g, ' times ')
    .replace(/·/g, ' dot ')
    .replace(/\s+/g, ' ')
    .trim();
}
