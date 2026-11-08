import { useRef } from 'react';
import { ImagePlusIcon, XIcon } from 'lucide-react';
import { InputGroupAddon, InputGroupButton } from '@/components/ui/input-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { DraftImage } from './images';

/** The images waiting to go with the message, over the input, each with a way to take it out. */
export function DraftImages({ images, onRemove, disabled }: { images: readonly DraftImage[]; onRemove(id: string): void; disabled: boolean }) {
  if (!images.length) return null;
  return (
    <InputGroupAddon align="block-start" aria-label="要发送的图片" className="gap-2 px-3.5 pt-3">
      {images.map((image, index) => (
        <span key={image.id} className="group/image relative size-14 shrink-0 overflow-hidden rounded-xl border border-border bg-muted">
          <img src={`data:${image.mediaType};base64,${image.data}`} alt={image.name} className="size-full object-cover" />
          <InputGroupButton size="icon-xs" variant="secondary" aria-label={`移除图片 ${index + 1}`} title={image.name} disabled={disabled} onClick={() => onRemove(image.id)}
            className="absolute top-1 right-1 size-5 rounded-full opacity-0 shadow-sm group-hover/image:opacity-100 focus-visible:opacity-100 [&_svg:not([class*=size-])]:size-3">
            <XIcon />
          </InputGroupButton>
        </span>
      ))}
    </InputGroupAddon>
  );
}

/** 添加图片, in the composer's footer: opens the file chooser for images to send. */
export function AddImages({ onFiles, disabled }: { onFiles(files: File[]): void; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <InputGroupButton size="icon-sm" variant="ghost" aria-label="添加图片" disabled={disabled} onClick={() => input.current?.click()} className="size-[30px] rounded-lg text-muted-foreground">
            <ImagePlusIcon className="group-hover/button:animate-icon-lift motion-reduce:animate-none" />
          </InputGroupButton>
        </TooltipTrigger>
        <TooltipContent side="top">添加图片，也可以直接粘贴或拖进来</TooltipContent>
      </Tooltip>
      <input ref={input} type="file" accept="image/*" multiple hidden tabIndex={-1}
        onChange={event => { onFiles([...event.currentTarget.files ?? []]); event.currentTarget.value = ''; }} />
    </>
  );
}
