import { defineConfig } from 'fumadocs-mdx/config';
import { remarkDirectiveAdmonition } from 'fumadocs-core/mdx-plugins/remark-directive-admonition';
import remarkDirective from 'remark-directive';

export default defineConfig({
  mdxOptions: {
    // :::note, :::tip and :::caution boxes, as in the developer docs in site/.
    remarkPlugins: (plugins) => [remarkDirective, remarkDirectiveAdmonition, ...plugins],
  },
});
