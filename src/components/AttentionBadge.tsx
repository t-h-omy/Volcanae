import './AttentionBadge.css';

interface AttentionBadgeProps {
  /** Accessible label. Omit when the surrounding control already names the state. */
  label?: string;
  /** Extra class, for example `attention-badge--inline` for use inside a row. */
  className?: string;
}

/** "!" marker for content waiting for the player. */
export function AttentionBadge({ label, className }: AttentionBadgeProps) {
  return (
    <span
      className={className ? `attention-badge ${className}` : 'attention-badge'}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      !
    </span>
  );
}
