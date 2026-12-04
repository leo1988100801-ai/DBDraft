import React, { useEffect, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { useGroupText, usePromptState } from './use-table-groups';

export const GroupNamePrompt: React.FC = () => {
    const { prompt, close } = usePromptState();
    const text = useGroupText();
    const [value, setValue] = useState('');

    useEffect(() => {
        setValue(prompt?.initial ?? '');
    }, [prompt]);

    const submit = () => {
        const name = value.trim();
        if (name) close(name);
    };

    return (
        <Dialog
            open={!!prompt}
            onOpenChange={(open) => {
                if (!open) close(null);
            }}
        >
            <DialogContent className="max-w-sm" showClose>
                <DialogHeader>
                    <DialogTitle>{prompt?.title}</DialogTitle>
                </DialogHeader>
                <Input
                    autoFocus
                    placeholder={text.groupName}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') submit();
                    }}
                />
                <DialogFooter>
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={() => close(null)}
                    >
                        {text.cancel}
                    </Button>
                    <Button
                        type="button"
                        disabled={!value.trim()}
                        onClick={submit}
                    >
                        {text.ok}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
