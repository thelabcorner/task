import type {ReactNode} from "react";
import {cn} from "../lib/utils";

/** Exactly one fixed-height window surface for both TanStack virtual grids. */
export function VirtualTableRows({
  height,children,className,
}:{
  height:number;children:ReactNode;className?:string;
}) {
  return <div className={cn("virtual-spacer",className)} style={{height}}>
    {children}
  </div>;
}
