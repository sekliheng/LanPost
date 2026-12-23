import { APP_NAME } from '../../../shared/app.ts';
import darkLogo from '../../../shared/assets/logo-dark-background.svg';
import lightLogo from '../../../shared/assets/logo-light-background.svg';
import redMark from '../../../shared/assets/mark-red.svg';

/** The tree on its own, for small places. Set a height: the width follows. */
export const LogoMark = ({ className }: { className: string }) => (
  <img src={redMark} alt={APP_NAME} draggable={false} className={`w-auto shrink-0 ${className}`} />
);

/** The tree with the name. Set a height: the width follows. */
export const Logo = ({ className }: { className: string }) => (
  <picture>
    <source srcSet={darkLogo} media="(prefers-color-scheme: dark)" />
    <img src={lightLogo} alt={APP_NAME} draggable={false} className={`w-auto ${className}`} />
  </picture>
);
