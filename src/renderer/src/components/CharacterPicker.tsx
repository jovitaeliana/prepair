import type { CharacterId } from "../../../shared/view-models";
import { characterArt, characterLabel } from "../art";

const CHARACTERS: CharacterId[] = ["crab", "turtle"];

export function CharacterPicker({
  value,
  onChange,
}: {
  value: CharacterId;
  onChange: (character: CharacterId) => void;
}) {
  return (
    <fieldset className="picker">
      <legend className="hidden">Character</legend>
      {CHARACTERS.map((character) => (
        <label key={character} className="pick">
          <input
            type="radio"
            name="character"
            value={character}
            checked={character === value}
            onChange={() => onChange(character)}
          />
          <img src={characterArt[character]} alt="" />
          {characterLabel[character]}
        </label>
      ))}
    </fieldset>
  );
}
