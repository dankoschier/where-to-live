import { boot } from "../../core/boot";
import { london } from "./config";

// index.html sits at the site root, so the data is at ./data/london/
boot(london, { dataBase: "data/london/" });
