import { boot } from "../../core/boot";
import { CITIES } from "..";
import { london } from "./config";

// index.html sits at the site root
boot(london, { root: "", cities: CITIES });
