<?php

namespace App\Services;

use App\Models\{Post, Comment as C};
use function App\Support\post_url;

class Grouped
{
    public function first(): ?C
    {
        return Post::find(1);
    }
}
