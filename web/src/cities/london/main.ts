import { boot } from "../../core/boot";
import { CITIES } from "..";
import { london } from "./config";

// london/index.html is one folder down from the site root
boot(london, { root: "../", cities: CITIES });
