import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import electricity from "./assets/Stromzaehler.png";
import gas from "./assets/Gaszaehler.png";

export type ClosingMeterEnergy = "strom" | "gas";
const originalImages = {
  strom: { src: electricity, height: 275 },
  gas: { src: gas, height: 276 },
};

export function ClosingMeterHelp({ title, body, back, energy, imageAlt }: {
  title: string; body: string; back: string; energy?: ClosingMeterEnergy; imageAlt: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = useId();
  const description = useId();
  const image = energy === "strom" || energy === "gas" ? originalImages[energy] : undefined;
  function close() {
    dialog.current?.close();
    trigger.current?.focus();
  }
  return <div className="closing-meter-help">
    <Button ref={trigger} type="button" variant="ghost" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v2"/>
      </svg>{title}
    </Button>
    <dialog ref={dialog} className="closing-meter-dialog" aria-labelledby={label} aria-describedby={description}
      onCancel={event => { event.preventDefault(); close(); }}>
      <h3 id={label} className="sr-only">{title}</h3>
      {image && <img className="closing-meter-image" src={image.src} alt={imageAlt} width={800} height={image.height}/>}
      <p id={description}>{body}</p>
      <Button className="v9-survey-action w-full" type="button" onClick={close}>{back}</Button>
    </dialog>
  </div>;
}
