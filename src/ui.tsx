import { t } from './i18n';
import { forwardRef, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight } from 'lucide-react';
import { CloseIcon } from './icons';

export { ContextMenu, Menu, Dialog };
export const TooltipProvider = Tooltip.Provider;

export const IconButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<'button'> & {
  label: string;
  shortcut?: string;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
}>(({ label, shortcut, tooltipSide = 'top', className, children, onPointerEnter, onPointerLeave, onPointerDown, ...props }, ref) => {
  const hovered = useRef(false);
  const [tipOpen, setTipOpen] = useState(false);
  return (
    <Tooltip.Root open={tipOpen} onOpenChange={next => setTipOpen(next && hovered.current)}>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          className={'icon-button ' + (className ?? '')}
          {...props}
          ref={ref}
          onPointerEnter={event => {
            hovered.current = true;
            onPointerEnter?.(event);
          }}
          onPointerLeave={event => {
            hovered.current = false;
            onPointerLeave?.(event);
          }}
          onPointerDown={event => {
            hovered.current = false;
            setTipOpen(false);
            onPointerDown?.(event);
          }}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tooltip" side={tooltipSide} sideOffset={7}>
          {label}{shortcut && <kbd>{shortcut}</kbd>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
});
IconButton.displayName = 'IconButton';

export function MenuContent({ children, align = 'end', side = 'bottom', className = '', onCloseAutoFocus }: {
  children: ReactNode; align?: 'start' | 'end'; side?: 'top' | 'bottom'; className?: string;
  onCloseAutoFocus?: ComponentPropsWithoutRef<typeof Menu.Content>['onCloseAutoFocus'];
}) {
  return <Menu.Portal><Menu.Content className={className ? 'menu ' + className : 'menu'} align={align} side={side} sideOffset={7}
    onCloseAutoFocus={onCloseAutoFocus}>
    {children}
  </Menu.Content></Menu.Portal>;
}

export function MenuSubmenu({ label, icon, disabled, children }: {
  label: string; icon: ReactNode; disabled?: boolean; children: ReactNode;
}) {
  return <Menu.Sub>
    <Menu.SubTrigger className="menu-item" disabled={disabled}>
      {icon}<span>{label}</span><ChevronRight className="menu-sub-chevron" />
    </Menu.SubTrigger>
    <Menu.Portal>
      <Menu.SubContent className="menu" sideOffset={2} alignOffset={-5} collisionPadding={10}
        onFocusOutside={event => {
          if (event.target instanceof Element && event.target.hasAttribute('data-radix-menu-content')) {
            event.preventDefault();
          }
        }}>
        {children}
      </Menu.SubContent>
    </Menu.Portal>
  </Menu.Sub>;
}

export function openContextFromKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  const anchor = event.currentTarget.getBoundingClientRect();
  event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: anchor.left + 16, clientY: anchor.bottom,
  }));
}

export function ContextMenuContent({ label, children }: { label: string; children: ReactNode }) {
  return <ContextMenu.Portal>
    <ContextMenu.Content className="menu" aria-label={label} collisionPadding={8}>{children}</ContextMenu.Content>
  </ContextMenu.Portal>;
}

export function MenuItem({ children, icon, shortcut, selected, danger, context, ...props }: ComponentPropsWithoutRef<typeof Menu.Item> & {
  icon?: ReactNode; shortcut?: string; selected?: boolean; danger?: boolean; context?: boolean;
}) {
  const Item = context ? ContextMenu.Item : Menu.Item;
  return <Item className={'menu-item' + (danger ? ' danger' : '')} {...props}>
    {icon}<span>{children}</span>{shortcut && <kbd className="menu-kbd" aria-hidden="true">{shortcut}</kbd>}
    {selected && <Check className="menu-check" />}
  </Item>;
}

export function Modal({ open, onOpenChange, title, icon, description, children, className = 'action-dialog', onOpenAutoFocus, onCloseAutoFocus, closeDisabled }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; icon?: ReactNode; description?: string;
  children: ReactNode; className?: string; closeDisabled?: boolean;
  onOpenAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onOpenAutoFocus'];
  onCloseAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onCloseAutoFocus'];
}) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal><Dialog.Overlay className="modal-overlay" />
      <Dialog.Content tabIndex={-1} className={'modal ' + className} onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={event => {
          if (onOpenAutoFocus) { onOpenAutoFocus(event); return; }
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
        }}
        {...(description ? {} : { 'aria-describedby': undefined })}>
        <header className="modal-header">
          {icon && <span className="modal-icon" aria-hidden="true">{icon}</span>}
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close asChild><IconButton label={t('common.close')} disabled={closeDisabled}><CloseIcon size={18} /></IconButton></Dialog.Close>
          {description && <Dialog.Description className="modal-description">{description}</Dialog.Description>}
        </header>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

