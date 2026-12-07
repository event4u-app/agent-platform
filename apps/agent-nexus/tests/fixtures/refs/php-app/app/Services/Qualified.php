<?php

namespace App;

class Qualified
{
    public function both(): array
    {
        return [new Models\Post(), new Blog\Post()];
    }
}
