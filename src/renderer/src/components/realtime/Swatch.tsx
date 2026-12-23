import type { SubscriptionColor } from '../../../../shared/realtime/request.ts';

const colors: Record<SubscriptionColor, string> = {
  teal: 'bg-accent',
  green: 'bg-get',
  blue: 'bg-put',
  amber: 'bg-post',
  purple: 'bg-patch',
  red: 'bg-danger',
};

/** Marks the messages of a subscription. */
export const Swatch = ({ color }: { color: SubscriptionColor }) => (
  <span aria-hidden className={`h-3.5 w-1 shrink-0 rounded-full ${colors[color]}`} />
);
