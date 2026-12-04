import React, { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/input/input';
import { Textarea } from '@/components/textarea/textarea';

export interface CommitInputProps {
    value: string;
    onCommit: (value: string) => void;
    placeholder?: string;
    className?: string;
    readOnly?: boolean;
    multiline?: boolean;
    title?: string;
    inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
    'data-cell'?: string;
}

/**
 * Text input that keeps typing local and writes to the diagram after a short
 * pause or on blur, so every keystroke doesn't create a history entry.
 */
export const CommitInput: React.FC<CommitInputProps> = ({
    value,
    onCommit,
    placeholder,
    className,
    readOnly,
    multiline,
    title,
    inputMode,
    'data-cell': dataCell,
}) => {
    const [local, setLocal] = useState(value);
    const latest = useRef(value);
    const focused = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout>>();
    const committed = useRef(value);
    const onCommitRef = useRef(onCommit);
    onCommitRef.current = onCommit;

    useEffect(() => {
        if (!focused.current) {
            setLocal(value);
            latest.current = value;
        }
        committed.current = value;
    }, [value]);

    const commit = () => {
        clearTimeout(timer.current);
        const next = latest.current;
        if (next !== committed.current) {
            committed.current = next;
            onCommitRef.current(next);
        }
    };
    const commitRef = useRef(commit);
    commitRef.current = commit;

    useEffect(() => () => commitRef.current(), []);

    const props = {
        value: local,
        placeholder,
        className,
        readOnly,
        inputMode,
        'data-cell': dataCell,
        title: title ?? (local || undefined),
        onFocus: () => {
            focused.current = true;
        },
        onBlur: () => {
            focused.current = false;
            commit();
        },
        onChange: (
            e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
        ) => {
            latest.current = e.target.value;
            setLocal(e.target.value);
            clearTimeout(timer.current);
            timer.current = setTimeout(commit, 400);
        },
    };

    return multiline ? (
        <Textarea {...props} />
    ) : (
        <Input
            {...props}
            onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
            }}
        />
    );
};
