import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-3.5",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/88",
        outline: "border border-input bg-card hover:bg-accent hover:text-accent-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent",
        ghost: "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
        destructive: "border border-destructive/30 bg-destructive/8 text-destructive hover:bg-destructive/13",
      },
      size: { default: "h-8 px-3", sm: "h-7 px-2.5", icon: "size-8 p-0", "icon-sm": "size-7 p-0" },
    },
    defaultVariants: { variant: "outline", size: "default" },
  },
);
export type ButtonProps = React.ComponentPropsWithRef<"button"> & VariantProps<typeof buttonVariants>;
export function Button({ className, variant, size, ...props }: ButtonProps) {
  return <button data-slot="button" data-icon-only={size === "icon" || size === "icon-sm"}
    className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}
