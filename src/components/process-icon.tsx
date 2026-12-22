import { FileCog } from "lucide-react";
import { useProcessIcon } from "../lib/process-icons";

type Props = {
  executable: string | null | undefined;
  name?: string;
  large?: boolean;
};

/** Native icon when available; neutral system-file placeholder otherwise. */
export function ProcessIcon({ executable, name, large = false }: Props) {
  const src = useProcessIcon(executable);
  return <span className={large ? "process-app-icon large" : "process-app-icon"} aria-hidden="true"
    title={executable || name || "Executable unavailable"}>
    {src
      ? <img src={src} alt="" width={large ? 32 : 18} height={large ? 32 : 18} draggable={false}/>
      : <FileCog size={large ? 21 : 15} strokeWidth={1.55}/>}
  </span>;
}
