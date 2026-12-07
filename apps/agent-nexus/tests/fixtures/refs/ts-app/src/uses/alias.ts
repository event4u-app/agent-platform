import { Post as Article } from "@/models/post";
import type { Post as BlogPost } from "@/blog/post";

export const b: Article = new Article();
export type B = BlogPost;
