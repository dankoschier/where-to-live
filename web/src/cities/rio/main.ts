import { boot } from "../../core/boot";
import { CITIES } from "..";
import { rio } from "./config";

// rio/index.html is one folder down from the site root
boot(rio, { root: "../", cities: CITIES });
