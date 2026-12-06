import { boot } from "../../core/boot";
import { rio } from "./config";

// rio/index.html is one folder down, so the data is at ../data/rio/
boot(rio, { dataBase: "../data/rio/" });
