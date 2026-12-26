import { $env } from "frontend-envs";
import "../../styles/global.css";
import { product } from "./product";

$env.setKey("apiUrl", product.apiBase(window.location.origin));
