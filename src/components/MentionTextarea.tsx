// A textarea with "@" roster autocomplete, shared by every comment box (item
// 10). Arrow keys move, Enter/Tab pick, Escape closes the list only; with the
// list closed every key goes to the caller's own handler.

import { useEffect, useId, useRef, useState, type ComponentPropsWithRef } from 'react';
import { refreshBots } from '../lib/bots';
import { matchOptions, mentionQuery, mentionRoster, type MentionOption } from '../lib/mentions';

type Props = Omit<ComponentPropsWithRef<'textarea'>, 'value' | 'onChange'> & {
  value: string;
  onValue: (value: string) => void;
  /** Open the list above the box (a composer at the bottom of a panel). */
  above?: boolean;
  roster?: MentionOption[];
};

export default function MentionTextarea({ value, onValue, above, roster, onKeyDown, onBlur, ref, ...rest }: Props) {
  const [query, setQuery] = useState<{ from: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [, setBotsVersion] = useState(0);
  // The bot list is server-owned; a fresh copy lands in the cache and re-renders.
  useEffect(() => {
    void refreshBots().then((changed) => changed && setBotsVersion((n) => n + 1));
  }, []);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  const options = query ? matchOptions(roster ?? mentionRoster(), query.query) : [];
  const open = options.length > 0;
  const current = Math.min(active, options.length - 1);

  const track = (el: HTMLTextAreaElement) => {
    setQuery(mentionQuery(el.value, el.selectionStart ?? el.value.length));
    setActive(0);
  };

  const pick = (option: MentionOption) => {
    if (!query) return;
    const head = `${value.slice(0, query.from)}@${option.label} `;
    const tail = value.slice(query.from + 1 + query.query.length).replace(/^ /, '');
    onValue(head + tail);
    setQuery(null);
    // After React has written the new value.
    setTimeout(() => {
      box.current?.focus();
      box.current?.setSelectionRange(head.length, head.length);
    }, 0);
  };

  return (
    <span className="mention-box">
      <textarea
        {...rest}
        ref={(el) => {
          box.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) ref.current = el;
        }}
        value={value}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
        onChange={(e) => {
          onValue(e.target.value);
          track(e.target);
        }}
        onClick={(e) => track(e.currentTarget)}
        onBlur={(e) => {
          setQuery(null);
          onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (open && !e.ctrlKey && !e.metaKey) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((current + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pick(options[current]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation(); // closes the list, not the panel
              setQuery(null);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {open && (
        <ul className={`mention-list${above ? ' above' : ''}`} id={listId} role="listbox" aria-label="Mention someone">
          {options.map((o, i) => (
            <li
              key={o.username}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              // mousedown, so the textarea does not blur first
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
            >
              <bdi>@{o.label}</bdi>
              {o.bot ? <span className="mention-badge">bot</span> : o.hint && <span className="muted">{o.hint}</span>}
              {o.bot && o.hint && <span className="muted">{o.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
