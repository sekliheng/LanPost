/**
 * Every color of the app. `index.css` holds the same values for the window, and a test keeps the
 * two equal and readable. This list is for what cannot use those: the empty window at the start,
 * the code editors, and pages that are shown elsewhere.
 */
const light = {
  canvas: '#ffffff',
  panel: '#faf7f7',
  /** Hovered things and input fields. */
  raised: '#f3eeee',
  /** Dialogs, menus, tooltips and notices. */
  float: '#ffffff',
  selected: '#fdecec',
  /** Decorative lines, and the background of what is pressed. */
  line: '#e6dddd',
  /** Borders of input fields, and disabled text and icons. */
  field: '#8f7f81',
  ink: '#1f1415',
  muted: '#6b5b5d',
  /** Links, what is active, and the focus ring. */
  brand: '#c5161d',
  /** The one main action. */
  primary: '#d92226',
  'primary-hover': '#b8181d',
  'primary-pressed': '#981318',
  'primary-ink': '#ffffff',
  /** Never alone: always with an icon and words. */
  danger: '#c5161d',
  success: '#166534',
  warning: '#a34700',
  info: '#1d4ed8',
  patch: '#7e22ce',
  delete: '#b4235a',
  /** Connections: WebSocket, Socket.IO and MQTT. */
  live: '#0f766e',
};

export type Color = keyof typeof light;

export const colors: Readonly<Record<'light' | 'dark', Readonly<Record<Color, string>>>> = {
  light,
  dark: {
    canvas: '#171011',
    panel: '#1f1617',
    raised: '#2a1f20',
    float: '#1f1617',
    selected: '#3a1a1c',
    line: '#3a2c2e',
    field: '#857375',
    ink: '#f7f1f1',
    muted: '#b5a5a7',
    brand: '#ff7a77',
    primary: '#d92226',
    'primary-hover': '#b8181d',
    'primary-pressed': '#981318',
    'primary-ink': '#ffffff',
    danger: '#ff7a77',
    success: '#4ade80',
    warning: '#fbbf4a',
    info: '#7ab0ff',
    patch: '#c99bff',
    delete: '#ff8fbf',
    live: '#4fd1c5',
  },
};

const methods: Readonly<Record<string, Color>> = {
  GET: 'success',
  POST: 'warning',
  PUT: 'info',
  PATCH: 'patch',
  DELETE: 'delete',
  WS: 'live',
  IO: 'live',
  MQ: 'live',
};

/** The color of an HTTP method, or of the badge of another kind of request. */
export const methodColorName = (method: string): Color => methods[method.toUpperCase()] ?? 'muted';

/** CSS variables for a page of its own, in both themes. */
export function cssColors(names: readonly Color[]): string {
  const list = (theme: 'light' | 'dark') =>
    names.map((name) => `--${name}:${colors[theme][name]}`).join(';');
  return `:root{color-scheme:light dark;${list('light')}}
@media(prefers-color-scheme:dark){:root{${list('dark')}}}`;
}
