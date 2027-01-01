/**
 * Upstream: https://github.com/kuratlielia/arc-library
 * Commit: fff39c044c6e3b86006e3a6acc9a32a821a80d99
 * File: registry/components/segmented-control/segmented-control.tsx
 * License: MIT (c) 2026 Elia Kuratli
 */

import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { motionTokens } from "../motion-tokens";
import styles from "./segmented-control.module.css";

export interface Segment {
  value: string;
  label?: ReactNode;
  id?: string;
  title?: string;
  /** Optional content after the label, such as a badge. */
  accessory?: ReactNode;
}

export interface SegmentedControlProps {
  options: Segment[];
  value: string;
  onValueChange: (value: string) => void;
  label?: string;
  /** Called when the pointer or focus reaches an option, before it is chosen. */
  onOptionIntent?: (value: string) => void;
  className?: string;
}

export function SegmentedControl({
  options,
  value,
  onValueChange,
  label,
  onOptionIntent,
  className,
}: SegmentedControlProps) {
  const id = useId();
  const reduced = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);

  // When the options are wider than the container, the track scrolls inside itself.
  useLayoutEffect(() => {
    const node = track.current;
    if (!node) return;
    const edges = () => {
      const rest = node.scrollWidth - node.clientWidth - node.scrollLeft;
      node.toggleAttribute("data-fade-start", node.scrollLeft > 1);
      node.toggleAttribute("data-fade-end", rest > 1);
    };
    edges();
    node.addEventListener("scroll", edges, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(edges);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", edges);
      observer?.disconnect();
    };
  }, [options.length]);

  // The selected option is always scrolled fully into view, with a little room so it clears the fade.
  const first = useRef(true);
  useEffect(() => {
    const node = track.current;
    const button = node?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!node || !button || node.scrollWidth <= node.clientWidth) {
      first.current = false;
      return;
    }
    const room = 20;
    const start = button.offsetLeft - room;
    const end = button.offsetLeft + button.offsetWidth + room - node.clientWidth;
    const left = node.scrollLeft > start ? start : node.scrollLeft < end ? end : node.scrollLeft;
    if (left !== node.scrollLeft) {
      node.scrollTo({ left: Math.max(0, left), behavior: first.current || reduced ? "auto" : "smooth" });
    }
    first.current = false;
  }, [value, reduced]);

  // Arrow keys, Home and End move the selection like a tab list; only the selected option is a tab stop.
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const last = options.length - 1;
    const target =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? selectedIndex === last ? 0 : selectedIndex + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? selectedIndex === 0 ? last : selectedIndex - 1
        : event.key === "Home" ? 0
        : event.key === "End" ? last
        : -1;
    if (target < 0 || !options[target]) return;
    event.preventDefault();
    onValueChange(options[target].value);
    const targetBtn = track.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(options[target].value)}"]`);
    targetBtn?.focus({ preventScroll: true });
  };

  return (
    <div className={`${styles.root} ${className ?? ""}`} role="group" aria-label={label}>
      <LayoutGroup id={id}>
        <motion.div ref={track} layoutScroll className={styles.track}>
          {options.map((option, index) => {
            const isSelected = value === option.value;
            const btnId = option.id ?? `${id}-${option.value}`;
            return (
              <button
                key={option.value}
                id={btnId}
                className={styles.button}
                type="button"
                data-value={option.value}
                aria-pressed={isSelected}
                tabIndex={index === selectedIndex ? 0 : -1}
                title={option.title}
                onClick={() => onValueChange(option.value)}
                onKeyDown={onKeyDown}
                onPointerEnter={onOptionIntent ? () => onOptionIntent(option.value) : undefined}
                onFocus={onOptionIntent ? () => onOptionIntent(option.value) : undefined}
              >
                {isSelected && (
                  <motion.span
                    className={styles.selection}
                    layoutId="selection"
                    layoutDependency={value}
                    transition={reduced ? { duration: 0 } : motionTokens.spring.morph}
                    aria-hidden="true"
                  />
                )}
                <span className={styles.label}>
                  {option.label}
                  {option.accessory}
                </span>
              </button>
            );
          })}
        </motion.div>
      </LayoutGroup>
    </div>
  );
}

export default SegmentedControl;
