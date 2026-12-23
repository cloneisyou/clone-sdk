'use client';

import { unstable_useComposerInput } from '@assistant-ui/react';
import { useState } from 'react';
import { TabCompletionInput } from './react.js';
import type { TabCompletionInputProps } from './react.js';

export function CloneComposerInput(props: Omit<TabCompletionInputProps, 'value' | 'onValueChange'> & {
  onValueChange?: (value: string) => void;
}) {
  const composer = unstable_useComposerInput({ disabled: props.disabled });
  const [local, setLocal] = useState({ value: composer.value, external: composer.value });
  if (local.external !== composer.value) setLocal({ value: composer.value, external: composer.value });
  return <TabCompletionInput {...props} value={local.external === composer.value ? local.value : composer.value}
    onValueChange={value => {
      setLocal({ value, external: composer.value }); composer.setText(value);
      props.onValueChange?.(value);
    }}
    disabled={composer.isDisabled}
    onKeyDown={event => {
      props.onKeyDown?.(event);
      if (!event.defaultPrevented && event.key === 'Enter' && !event.shiftKey
        && !event.nativeEvent.isComposing && event.keyCode !== 229 && composer.canSend) {
        event.preventDefault();
        composer.send();
      }
    }} />;
}
