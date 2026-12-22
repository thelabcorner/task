import { Children, isValidElement, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronRight, Settings2 } from "lucide-react";
import { ScrollView } from "./scroll-view";
import { GENERAL_SECTIONS, type GeneralSection } from "./settings-navigation";
export function GeneralSettingsWorkspace({section,children}:{section:GeneralSection;children:ReactNode}) {
  const viewport=useRef<HTMLDivElement>(null);
  const selected=GENERAL_SECTIONS.find(item=>item.id===section)!;
  const content=Children.toArray(children).find(child=>isValidElement<{"data-settings-section"?:string}>(child)&&child.props["data-settings-section"]===section);
  useLayoutEffect(()=>{viewport.current?.scrollTo({top:0});},[section]);
  return <section className="task-general-workspace task-general-settings" aria-label="General settings">
      <div className="task-general-toolbar"><Settings2 size={14}/><span>General</span><ChevronRight size={12}/><strong>{selected.label}</strong></div>
      <ScrollView label="General settings content" className="task-general-scroll" viewportClassName="task-settings-viewport" viewportRef={viewport}>
        <div className="task-general-content">{content}</div>
      </ScrollView>
  </section>;
}
