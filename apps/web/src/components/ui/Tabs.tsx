'use client';

import { useRef, type KeyboardEvent } from 'react';

export interface TabItem {
  id: string;
  label: string;
  count?: number;
}

export interface TabsProps {
  items: readonly TabItem[];
  activeId: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  idPrefix?: string;
}

export function Tabs({ items, activeId, onChange, ariaLabel, idPrefix = '' }: TabsProps) {
  const prefix = idPrefix.length > 0 ? `${idPrefix}-` : '';
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>): void => {
    const count = items.length;
    if (count === 0) return;

    let targetIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      targetIndex = (index + 1) % count;
    } else if (event.key === 'ArrowLeft') {
      targetIndex = (index - 1 + count) % count;
    } else if (event.key === 'Home') {
      targetIndex = 0;
    } else if (event.key === 'End') {
      targetIndex = count - 1;
    }

    if (targetIndex === null) return;
    const nextItem = items[targetIndex];
    if (!nextItem) return;

    event.preventDefault();
    onChange(nextItem.id);
    refs.current[targetIndex]?.focus();
  };

  return (
    <div className="kb-tablist" role="tablist" aria-label={ariaLabel}>
      {items.map((item, index) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            ref={(el) => {
              refs.current[index] = el;
            }}
            id={`${prefix}tab-${item.id}`}
            type="button"
            role="tab"
            className="kb-tab"
            aria-selected={selected}
            aria-controls={`${prefix}panel-${item.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => {
              onChange(item.id);
            }}
            onKeyDown={(event) => {
              handleKeyDown(index, event);
            }}
          >
            <span>{item.label}</span>
            {item.count !== undefined ? <span className="kb-tab-count">{item.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
