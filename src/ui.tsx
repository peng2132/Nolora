import { forwardRef, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, X } from 'lucide-react';

export { ContextMenu, Menu, Dialog };
export const TooltipProvider = Tooltip.Provider;

export const IconButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<'button'> & {
  label: string;
  shortcut?: string;
}>(({ label, shortcut, className, children, ...props }, ref) => (
  <Tooltip.Root>
    <Tooltip.Trigger asChild>
      <button type="button" aria-label={label} className={'icon-button ' + (className ?? '')} {...props} ref={ref}>
        {children}
      </button>
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content className="tooltip" sideOffset={7}>
        {label}{shortcut && <kbd>{shortcut}</kbd>}
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
));
IconButton.displayName = 'IconButton';

export function MenuContent({ children, align = 'end', side = 'bottom', className = '' }: {
  children: ReactNode; align?: 'start' | 'end'; side?: 'top' | 'bottom'; className?: string;
}) {
  return <Menu.Portal><Menu.Content className={className ? 'menu ' + className : 'menu'} align={align} side={side} sideOffset={7}>
    {children}
  </Menu.Content></Menu.Portal>;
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

export function MenuItem({ children, icon, selected, danger, context, ...props }: ComponentPropsWithoutRef<typeof Menu.Item> & {
  icon?: ReactNode; selected?: boolean; danger?: boolean; context?: boolean;
}) {
  const Item = context ? ContextMenu.Item : Menu.Item;
  return <Item className={'menu-item' + (danger ? ' danger' : '')} {...props}>
    {icon}<span>{children}</span>{selected && <Check className="menu-check" />}
  </Item>;
}

export function Modal({ open, onOpenChange, title, description, children, className = '', onOpenAutoFocus }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string;
  children: ReactNode; className?: string;
  onOpenAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onOpenAutoFocus'];
}) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal><Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className={'modal ' + className} onOpenAutoFocus={onOpenAutoFocus}
        {...(description ? {} : { 'aria-describedby': undefined })}>
        <header className="modal-header">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close asChild><IconButton label="关闭"><X size={18} /></IconButton></Dialog.Close>
        </header>
        {description && <Dialog.Description className="modal-description">{description}</Dialog.Description>}
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

