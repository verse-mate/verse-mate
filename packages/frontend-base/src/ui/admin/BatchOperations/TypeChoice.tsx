import { Check } from "../frame/Check";
import parts from "../frame/parts.module.css";
import styles from "./BatchOperations.module.css";
import { labelOf } from "./batches";

export const TYPES = ["summary", "detailed", "byline"];

export interface TypeChoiceProps {
  legend: string;
  types?: string[];
  chosen: string[];
  needed?: boolean;
  onChange: (types: string[]) => void;
}

export const TypeChoice = ({
  legend,
  types = TYPES,
  chosen,
  needed,
  onChange,
}: TypeChoiceProps) => (
  <fieldset className={parts.choices}>
    <legend>{legend}</legend>
    {types.map((type) => (
      <Check
        key={type}
        label={labelOf(type)}
        on={chosen.includes(type)}
        onChange={(on) =>
          onChange(
            TYPES.filter((one) => (one === type ? on : chosen.includes(one))),
          )
        }
      />
    ))}
    {needed && chosen.length === 0 ? (
      <p role="alert" className={`${parts.fieldError} ${styles.whole}`}>
        Choose at least one.
      </p>
    ) : null}
  </fieldset>
);
