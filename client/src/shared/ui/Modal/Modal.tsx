import React, { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "../Button/Button";
import { Icon } from "../Icon";
import "./Modal.css";

interface ModalProps {
    open: boolean;
    onClose: () => void;
    title: string;
    children: ReactNode;
    hideHeader?: boolean;
    className?: string;
}

const Modal = ({ open, onClose, title, children, hideHeader = false, className = '' }: ModalProps) => {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (open && !dialog.open) {
            dialog.showModal();
        } else if (!open && dialog.open) {
            dialog.close();
        }
    }, [open]);

    const onClick = (event: React.MouseEvent<HTMLDialogElement>) => {
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;

        const rect = event.currentTarget.getBoundingClientRect();
        const x = event.clientX;
        const y = event.clientY;
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
            onClose();
        }
    }

    return (
        <dialog
            className={`modal${hideHeader ? ' modal--without-header' : ''}${className ? ` ${className}` : ''}`}
            ref={dialogRef}
            aria-labelledby={hideHeader ? undefined : titleId}
            aria-label={hideHeader ? title : undefined}
            onCancel={(event) => {
                event.stopPropagation();
                if (event.target !== event.currentTarget) return;
                event.preventDefault();
                onClose();
            }}
            onClick={onClick}
        >
            {!hideHeader && <header className="modal__header">
                <h2 id={titleId} className="modal__title">{title}</h2>
                <Button className="modal__close" variant="secondary" onClick={onClose} type="button" aria-label="Закрыть окно">
                    <Icon icon="action-close" />
                </Button>
            </header>}
            {hideHeader && <Button className="modal__close modal__close--floating" variant="secondary" onClick={onClose} type="button" aria-label="Закрыть окно">
                <Icon icon="action-close" />
            </Button>}
            <div className="modal__body">{children}</div>
        </dialog>
    );
};

export default Modal;
