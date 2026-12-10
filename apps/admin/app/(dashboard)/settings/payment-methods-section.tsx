'use client';

import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import {
  GYM_PAYMENT_METHOD_DESCRIPTION_MAX,
  GYM_PAYMENT_METHOD_NAME_MAX,
  GYM_PAYMENT_METHODS_MAX,
  paymentMethodSchema,
  type GymPaymentMethod,
  type GymPaymentMethodList,
  type PaymentMethod,
} from '@fit/types';
import { Button, Switch } from '@fit/ui-kit';
import { Icon, useToast } from '@/components/ui';
import { usePaymentMethodText } from '@/lib/use-payment-method-text';
import {
  createPaymentMethodAction,
  deletePaymentMethodAction,
  reorderPaymentMethodsAction,
  updatePaymentMethodAction,
  type ActionResult,
} from './actions';

/** The kinds in the order the "Add method" picker explains them. */
const KINDS: readonly PaymentMethod[] = paymentMethodSchema.options;

/** The i18n key fragment for each kind (`paymentMethods.kinds.<key>`). */
const KIND_KEY: Record<PaymentMethod, string> = {
  cash: 'cash',
  card: 'card',
  bank_transfer: 'bankTransfer',
  member_account: 'memberAccount',
};

const styles = stylex.create({
  kitGlyph: { height: '1rem', width: '1rem' },
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  note: {
    margin: 0,
    fontSize: '0.8125rem',
    color: 'var(--color-text-secondary)',
  },
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.625rem',
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-background-muted)',
    padding: '0.75rem',
    boxShadow: 'inset 0 0 0 1px var(--color-border)',
  },
  rowOff: {
    opacity: 0.7,
  },
  rowHead: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
  },
  rowTitle: {
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 10rem',
    minWidth: 0,
  },
  rowName: {
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
    overflowWrap: 'anywhere',
  },
  rowKind: {
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  // The reorder / delete buttons and the on/off switch share the header line,
  // after the label; on a narrow screen they wrap together under it.
  rowControls: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    flex: '0 0 auto',
  },
  // The kit Switch is a full-width row by default; here it sits inline, its
  // visible label beside the track.
  switchInline: {
    width: 'auto',
    gap: '0.5rem',
    paddingBlock: 0,
    marginInlineStart: '0.5rem',
  },
  iconBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '2rem',
    height: '2rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: {
      default: 'var(--color-background-surface)',
      ':hover': 'var(--color-background-muted)',
    },
    color: 'var(--color-text-primary)',
    cursor: {
      default: 'pointer',
      ':disabled': 'not-allowed',
    },
    opacity: {
      default: 1,
      ':disabled': 0.4,
    },
  },
  fields: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
  },
  input: {
    minWidth: '10rem',
    flex: '1 1 12rem',
    height: '2.5rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.625rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
    outline: 'none',
  },
  offNotice: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  addCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: 'var(--color-border-emphasized)',
    padding: '0.75rem',
  },
  fieldLabel: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
    flex: '1 1 12rem',
    fontSize: '0.8125rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  kindList: {
    display: 'grid',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': '1fr 1fr',
    },
    gap: '0.5rem',
    margin: 0,
    padding: 0,
    borderStyle: 'none',
  },
  kindLegend: {
    marginBottom: '0.25rem',
    padding: 0,
    fontSize: '0.8125rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  kindOption: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.5rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    padding: '0.625rem',
    cursor: 'pointer',
  },
  kindOptionSelected: {
    borderColor: 'var(--color-text-accent)',
    backgroundColor: 'var(--color-accent-muted)',
  },
  kindText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.125rem',
  },
  kindName: {
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  kindHint: {
    fontSize: '0.75rem',
    lineHeight: 1.35,
    color: 'var(--color-text-secondary)',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.5rem',
  },
});

/**
 * Settings → Payment methods: the options staff pick when taking a payment.
 *
 * Saved method by method, straight through its own endpoints — not through the
 * settings form's Save bar — the way the Locations card renames a branch: a
 * method switched off here is gone from the till on its next render, and the
 * form around it never holds a stale copy of the list. Every write answers with
 * the whole list, which replaces the local one.
 *
 * Rendered INSIDE the settings `<form>`, so every button is `type="button"` and
 * Enter in a field saves that row rather than submitting the form.
 *
 * A gym that never edited the list sees the built-in methods (served virtually by
 * the API); the first change saves them as the gym's own list.
 */
export function PaymentMethodsSection({ initial }: { initial: GymPaymentMethodList | null }) {
  const t = useTranslations('admin.settings.paymentMethods');
  const textOf = usePaymentMethodText();
  const { toast } = useToast();
  const [list, setList] = useState<GymPaymentMethodList | null>(initial);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  if (list === null) {
    return (
      <p role="alert" {...stylex.props(styles.note)}>
        {t('loadFailed')}
      </p>
    );
  }
  const methods = list.methods;
  const activeCount = methods.filter((method) => method.active).length;

  /** Run one write; on success adopt the returned list and confirm with `message`. */
  async function run(
    write: () => Promise<ActionResult<GymPaymentMethodList>>,
    message: string,
  ): Promise<boolean> {
    setBusy(true);
    try {
      const result = await write();
      if (!result.ok) {
        toast(result.error, { tone: 'danger', icon: 'info' });
        return false;
      }
      setList(result.data);
      toast(message, { tone: 'success', icon: 'check' });
      // No `router.refresh()`: the returned list is the whole truth for this card,
      // and re-rendering the settings page would hand the general form new props
      // for nothing. The till and member pages read the list on their own render.
      return true;
    } finally {
      setBusy(false);
    }
  }

  function move(index: number, by: -1 | 1): void {
    const next = [...methods];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(index + by, 0, moved);
    void run(
      () => reorderPaymentMethodsAction(next.map((method) => method.id)),
      t('toast.reordered'),
    );
  }

  return (
    <div {...stylex.props(styles.stack)}>
      {!list.customised ? <p {...stylex.props(styles.note)}>{t('defaultsNote')}</p> : null}

      {methods.map((method, index) => (
        <MethodRow
          key={method.id}
          method={method}
          busy={busy}
          isFirst={index === 0}
          isLast={index === methods.length - 1}
          isLastActive={method.active && activeCount === 1}
          onMove={(by) => move(index, by)}
          onToggle={(active) =>
            void run(
              () => updatePaymentMethodAction(method.id, { active }),
              // Switching off is the "remove" for a method with history: the
              // toast says what that means for the till and for past payments.
              active
                ? t('toast.activated', { name: textOf(method).label })
                : t('toast.deactivated', { name: textOf(method).label }),
            )
          }
          onSave={(patch) =>
            run(
              () => updatePaymentMethodAction(method.id, patch),
              t('toast.saved', {
                name:
                  patch.name === undefined
                    ? textOf(method).label
                    : textOf({ ...method, name: patch.name }).label,
              }),
            )
          }
          onRemove={() =>
            void run(
              () => deletePaymentMethodAction(method.id),
              t('toast.removed', { name: textOf(method).label }),
            )
          }
        />
      ))}

      {adding ? (
        <AddMethodForm
          busy={busy}
          onCancel={() => setAdding(false)}
          onAdd={async (input) => {
            const ok = await run(
              () => createPaymentMethodAction(input),
              t('toast.added', { name: input.name }),
            );
            if (ok) setAdding(false);
          }}
        />
      ) : (
        <div>
          <Button
            variant="secondary"
            size="inline"
            type="button"
            onClick={() => setAdding(true)}
            disabled={busy || methods.length >= GYM_PAYMENT_METHODS_MAX}
            icon={<Icon name="plus" {...stylex.props(styles.kitGlyph)} />}
            label={t('add')}
          />
        </div>
      )}
    </div>
  );
}

/**
 * One method: a compact header (its label and kind, the reorder / delete buttons
 * and a labelled on/off switch on one line), then its name and second line.
 *
 * A built-in method the gym never renamed has no stored text: its label and
 * second line are this console's translations. Its fields start from those, and
 * clearing the name returns a renamed built-in to the translated label.
 */
function MethodRow({
  method,
  busy,
  isFirst,
  isLast,
  isLastActive,
  onMove,
  onToggle,
  onSave,
  onRemove,
}: {
  method: GymPaymentMethod;
  busy: boolean;
  isFirst: boolean;
  isLast: boolean;
  isLastActive: boolean;
  onMove: (by: -1 | 1) => void;
  onToggle: (active: boolean) => void;
  onSave: (patch: { name?: string | null; description?: string | null }) => Promise<boolean>;
  onRemove: () => void;
}) {
  const t = useTranslations('admin.settings.paymentMethods');
  const textOf = usePaymentMethodText();
  const text = textOf(method);
  /** What a built-in is called when the gym has not renamed it, in this console's language. */
  const builtinLabel = textOf({ ...method, name: null }).label;
  const shownHint = text.hint ?? '';

  const [name, setName] = useState(text.label);
  const [description, setDescription] = useState(shownHint);
  const trimmedName = name.trim();
  const trimmedDescription = description.trim();

  // A built-in may be cleared back to its translated label; a gym's own method
  // always needs a name.
  const resetsName = method.isSystem && trimmedName === '';
  const nameChanged = resetsName ? method.name !== null : trimmedName !== text.label;
  const nameValid = resetsName || trimmedName.length > 0;
  const descriptionChanged = trimmedDescription !== shownHint;
  const dirty = nameValid && (nameChanged || descriptionChanged);

  function save(): void {
    if (!dirty || busy) return;
    void onSave({
      ...(nameChanged ? { name: resetsName ? null : trimmedName } : {}),
      ...(descriptionChanged ? { description: trimmedDescription || null } : {}),
    });
  }

  // Enter saves this row; the section is not inside the settings form, but a
  // stray submit of anything around it must still never be possible.
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    save();
  }

  const removable = !method.isSystem && !method.used;

  return (
    <div {...stylex.props(styles.row, !method.active && styles.rowOff)}>
      <div {...stylex.props(styles.rowHead)}>
        <div {...stylex.props(styles.rowTitle)}>
          <span {...stylex.props(styles.rowName)}>{text.label}</span>
          <span {...stylex.props(styles.rowKind)}>
            {t('countsAs', { kind: t(`kinds.${KIND_KEY[method.kind]}.label`) })}
            {method.isSystem ? ` · ${t('builtIn')}` : ''}
          </span>
        </div>
        <div {...stylex.props(styles.rowControls)}>
          <button
            type="button"
            aria-label={t('moveUp', { name: text.label })}
            title={t('moveUp', { name: text.label })}
            disabled={busy || isFirst}
            onClick={() => onMove(-1)}
            {...stylex.props(styles.iconBtn)}
          >
            <Icon name="chevronUp" {...stylex.props(styles.kitGlyph)} />
          </button>
          <button
            type="button"
            aria-label={t('moveDown', { name: text.label })}
            title={t('moveDown', { name: text.label })}
            disabled={busy || isLast}
            onClick={() => onMove(1)}
            {...stylex.props(styles.iconBtn)}
          >
            <Icon name="chevronDown" {...stylex.props(styles.kitGlyph)} />
          </button>
          {removable ? (
            <button
              type="button"
              aria-label={t('remove', { name: text.label })}
              title={t('remove', { name: text.label })}
              disabled={busy || isLastActive}
              onClick={onRemove}
              {...stylex.props(styles.iconBtn)}
            >
              <Icon name="trash" {...stylex.props(styles.kitGlyph)} />
            </button>
          ) : null}
          <Switch
            label={t('activeShort')}
            checked={method.active}
            // The last method on cannot go off — the till would have nothing to offer.
            disabled={busy || isLastActive}
            onChange={onToggle}
            xstyle={styles.switchInline}
          />
        </div>
      </div>

      <div {...stylex.props(styles.fields)}>
        <input
          type="text"
          value={name}
          maxLength={GYM_PAYMENT_METHOD_NAME_MAX}
          aria-label={t('nameAria', { name: text.label })}
          placeholder={method.isSystem ? builtinLabel : t('namePlaceholder')}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={onKeyDown}
          disabled={busy}
          {...stylex.props(styles.input)}
        />
        <input
          type="text"
          value={description}
          maxLength={GYM_PAYMENT_METHOD_DESCRIPTION_MAX}
          aria-label={t('descriptionAria', { name: text.label })}
          placeholder={t('descriptionPlaceholder')}
          onChange={(event) => setDescription(event.target.value)}
          onKeyDown={onKeyDown}
          disabled={busy}
          {...stylex.props(styles.input)}
        />
        <Button
          variant="secondary"
          size="inline"
          type="button"
          onClick={save}
          disabled={!dirty || busy}
          icon={<Icon name="check" {...stylex.props(styles.kitGlyph)} />}
          label={t('save')}
        />
      </div>

      {isLastActive ? <p {...stylex.props(styles.offNotice)}>{t('lastActiveNote')}</p> : null}
      {!method.active ? <p {...stylex.props(styles.offNotice)}>{t('offNotice')}</p> : null}
    </div>
  );
}

/** "Add method": a name, an optional second line, and what kind of money it is. */
function AddMethodForm({
  busy,
  onCancel,
  onAdd,
}: {
  busy: boolean;
  onCancel: () => void;
  onAdd: (input: {
    name: string;
    description: string | null;
    kind: PaymentMethod;
  }) => Promise<void>;
}) {
  const t = useTranslations('admin.settings.paymentMethods');
  const groupName = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<PaymentMethod>('card');
  const ready = name.trim().length > 0 && !busy;

  function submit(): void {
    if (!ready) return;
    void onAdd({ name: name.trim(), description: description.trim() || null, kind });
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    submit();
  }

  return (
    <div {...stylex.props(styles.addCard)}>
      <div {...stylex.props(styles.fields)}>
        <label {...stylex.props(styles.fieldLabel)}>
          {t('nameLabel')}
          <input
            type="text"
            value={name}
            maxLength={GYM_PAYMENT_METHOD_NAME_MAX}
            placeholder={t('namePlaceholder')}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={onKeyDown}
            disabled={busy}
            autoFocus
            {...stylex.props(styles.input)}
          />
        </label>
        <label {...stylex.props(styles.fieldLabel)}>
          {t('descriptionLabel')}
          <input
            type="text"
            value={description}
            maxLength={GYM_PAYMENT_METHOD_DESCRIPTION_MAX}
            placeholder={t('descriptionPlaceholder')}
            onChange={(event) => setDescription(event.target.value)}
            onKeyDown={onKeyDown}
            disabled={busy}
            {...stylex.props(styles.input)}
          />
        </label>
      </div>

      <fieldset {...stylex.props(styles.kindList)}>
        <legend {...stylex.props(styles.kindLegend)}>{t('kindLegend')}</legend>
        {KINDS.map((value) => (
          <label
            key={value}
            {...stylex.props(styles.kindOption, kind === value && styles.kindOptionSelected)}
          >
            <input
              type="radio"
              name={groupName}
              value={value}
              checked={kind === value}
              onChange={() => setKind(value)}
              disabled={busy}
            />
            <span {...stylex.props(styles.kindText)}>
              <span {...stylex.props(styles.kindName)}>{t(`kinds.${KIND_KEY[value]}.label`)}</span>
              <span {...stylex.props(styles.kindHint)}>{t(`kinds.${KIND_KEY[value]}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p {...stylex.props(styles.note)}>{t('kindFixedNote')}</p>

      <div {...stylex.props(styles.actions)}>
        <Button
          variant="primary"
          size="inline"
          type="button"
          onClick={submit}
          disabled={!ready}
          icon={<Icon name="plus" {...stylex.props(styles.kitGlyph)} />}
          label={t('addSubmit')}
        />
        <Button
          variant="ghost"
          size="inline"
          type="button"
          onClick={onCancel}
          label={t('cancel')}
        />
      </div>
    </div>
  );
}
