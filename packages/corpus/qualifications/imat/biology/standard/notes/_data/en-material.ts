import type { MaterialList } from "@shoklan/pustaka-contracts/corpus";
import { BASE_PATH } from ".";

const enMaterials: MaterialList = [
  {
    title: "The Chemistry of Life",
    description: "",
    href: `${BASE_PATH}/the-chemistry-of-life`,
    items: [
      {
        title: "Biochemistry and Water",
        href: `${BASE_PATH}/the-chemistry-of-life/biochemistry-and-water`,
      },
      {
        title: "Biological Macromolecules and Enzymes",
        href: `${BASE_PATH}/the-chemistry-of-life/biological-macromolecules-and-enzymes`,
      }
    ],
  },
  {
    title: "Cell Biology",
    description: "",
    href: `${BASE_PATH}/cell-biology`,
    items: [
      {
        title: "Cell Theory and Structure",
        href: `${BASE_PATH}/cell-biology/cell-theory-and-structure`,
      },
      {
        title: "The Cell Membrane and Transport",
        href: `${BASE_PATH}/cell-biology/cell-membrane-and-transport`,
      },
      {
        title: "The Cell Cycle",
        href: `${BASE_PATH}/cell-biology/the-cell-cycle`,
      }
    ],
  },
  {
    title: "Genetics and Heredity",
    description: "",
    href: `${BASE_PATH}/genetics-and-heredity`,
    items: [
      {
        title: "Mendelian and Classical Genetics",
        href: `${BASE_PATH}/genetics-and-heredity/mendelian-and-classical-genetics`,
      },
      {
        title: "Molecular Genetics",
        href: `${BASE_PATH}/genetics-and-heredity/molecular-genetics`,
      },
      {
        title: "Human Genetics and Mutations",
        href: `${BASE_PATH}/genetics-and-heredity/human-genetics-and-mutations`,
      }
    ],
  },
  {
    title: "Anatomy and Physiology",
    description: "",
    href: `${BASE_PATH}/anatomy-and-physiology`,
    items: [
      {
        title: "Tissues and Homeostasis",
        href: `${BASE_PATH}/anatomy-and-physiology/tissues-and-homeostasis`,
      },
      {
        title: "Human Organ Systems",
        href: `${BASE_PATH}/anatomy-and-physiology/human-organ-systems`,
      }
    ],
  },
  {
    title: "Bioenergetics",
    description: "",
    href: `${BASE_PATH}/bioenergetics`,
    items: [
      {
        title: "Energy, ATP, and Redox Reactions",
        href: `${BASE_PATH}/bioenergetics/energy-atp-and-redox`,
      },
      {
        title: "Cellular Respiration and Photosynthesis",
        href: `${BASE_PATH}/bioenergetics/cellular-respiration-and-photosynthesis`,
      }
    ],
  },
  {
    title: "Evolution and Biotechnology",
    description: "",
    href: `${BASE_PATH}/evolution-and-biotechnology`,
    items: [
      {
        title: "Evolution and Natural Selection",
        href: `${BASE_PATH}/evolution-and-biotechnology/evolution-and-natural-selection`,
      },
      {
        title: "Biotechnology",
        href: `${BASE_PATH}/evolution-and-biotechnology/biotechnology`,
      }
    ],
  }
];

export default enMaterials;
