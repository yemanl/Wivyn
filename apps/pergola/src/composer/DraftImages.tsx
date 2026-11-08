import { useRef, useState } from 'react';
import { EyeIcon, ImagePlusIcon, XIcon } from 'lucide-react';
import { InputGroupAddon, InputGroupButton } from '@/components/ui/input-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { DraftImage } from './images';

/** The images waiting to go with the message, over the input, each with a way to take it out. */
export function DraftImages({ images, onRemove, disabled }: { images: readonly DraftImage[]; onRemove(id: string): void; disabled: boolean }) {
  const [previewImage, setPreviewImage] = useState<DraftImage | null>(null);

  if (!images.length) return null;
  return (
    <>
      <InputGroupAddon align="block-start" aria-label="要发送的图片" className="gap-2 px-3.5 pt-3">
        {images.map((image, index) => (
          <span
            key={image.id}
            className="group/image relative size-14 shrink-0 overflow-hidden rounded-xl border border-border bg-muted"
          >
            <button
              type="button"
              onClick={() => setPreviewImage(image)}
              aria-label={`预览图片 ${image.name || index + 1}`}
              className="relative block size-full cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img src={`data:${image.mediaType};base64,${image.data}`} alt={image.name} className="size-full object-cover" />
              <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity group-hover/image:opacity-100">
                <EyeIcon className="size-4 text-white drop-shadow-xs" />
              </span>
            </button>
            <InputGroupButton
              size="icon-xs"
              variant="secondary"
              aria-label={`移除图片 ${index + 1}`}
              title={image.name}
              disabled={disabled}
              onClick={() => {
                onRemove(image.id);
                if (previewImage?.id === image.id) setPreviewImage(null);
              }}
              className="absolute top-1 right-1 size-5 rounded-full opacity-0 shadow-xs group-hover/image:opacity-100 focus-visible:opacity-100 [&_svg:not([class*=size-])]:size-3"
            >
              <XIcon />
            </InputGroupButton>
          </span>
        ))}
      </InputGroupAddon>

      <Dialog open={previewImage !== null} onOpenChange={open => { if (!open) setPreviewImage(null); }}>
        <DialogContent className="max-w-[85vw] sm:max-w-3xl gap-3 p-4">
          <DialogHeader>
            <DialogTitle className="truncate pr-6 text-sm font-medium text-foreground">
              {previewImage?.name || '图片预览'}
            </DialogTitle>
            <DialogDescription className="sr-only">准备发送的图片大图预览</DialogDescription>
          </DialogHeader>
          {previewImage && (
            <div className="flex max-h-[75vh] w-full items-center justify-center overflow-hidden rounded-lg bg-well/60 p-1">
              <img
                src={`data:${previewImage.mediaType};base64,${previewImage.data}`}
                alt={previewImage.name}
                className="max-h-[72vh] max-w-full rounded-md object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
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
