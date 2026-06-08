<?php
/*
 * This file is part of Part-DB (https://github.com/Part-DB/Part-DB-symfony).
 *
 *  Copyright (C) 2019 - 2025 Jan Böhmer (https://github.com/jbtronics)
 *
 *  This program is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU Affero General Public License as published
 *  by the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU Affero General Public License for more details.
 *
 *  You should have received a copy of the GNU Affero General Public License
 *  along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

declare(strict_types=1);

namespace App\Services\LabelSystem\BarcodeScanner;

use App\Entity\Parameters\PartParameter;
use App\Entity\Parts\Category;
use App\Entity\Parts\Part;
use App\Entity\Parts\PartLot;
use Doctrine\ORM\EntityManagerInterface;

/**
 * Turns a decoded {@see SSMGBarcodeScanResult} into real Part-DB data: it finds or
 * creates the "SSMG" category, the design Part (with module / material / thickness
 * parameters) and one unit lot carrying the full code as its user barcode.
 *
 * Idempotent: an already-registered board (lot with the same user barcode) is returned
 * as-is, and an existing design Part is reused rather than duplicated.
 */
class SSMGBoardRegistrar
{
    private const CATEGORY_NAME = 'SSMG';
    private const PARAMETER_GROUP = 'Board';

    public function __construct(private readonly EntityManagerInterface $em)
    {
    }

    /**
     * Find or create the design Part and unit lot for the given scan, returning the lot.
     */
    public function register(SSMGBarcodeScanResult $scan): PartLot
    {
        //If this exact board was already registered, just return its lot.
        $existingLot = $this->em->getRepository(PartLot::class)->findOneBy(['user_barcode' => $scan->fullCode]);
        if ($existingLot instanceof PartLot) {
            return $existingLot;
        }

        $category = $this->findOrCreateCategory();
        $part = $this->findOrCreatePart($scan, $category);

        $lot = new PartLot();
        $lot->setPart($part);
        $lot->setAmount(1);
        $lot->setDescription(sprintf('Unit %s - released %s %s', $scan->unit, $scan->day, $scan->month));
        $lot->setUserBarcode($scan->fullCode);

        $this->em->persist($lot);
        $this->em->flush();

        return $lot;
    }

    private function findOrCreateCategory(): Category
    {
        $category = $this->em->getRepository(Category::class)->findOneBy(['name' => self::CATEGORY_NAME]);
        if ($category instanceof Category) {
            return $category;
        }

        $category = new Category();
        $category->setName(self::CATEGORY_NAME);
        $this->em->persist($category);

        return $category;
    }

    private function findOrCreatePart(SSMGBarcodeScanResult $scan, Category $category): Part
    {
        $part = $this->em->getRepository(Part::class)->findOneBy(['name' => $scan->designName]);
        if ($part instanceof Part) {
            return $part;
        }

        $part = new Part();
        $part->setName($scan->designName);
        $part->setCategory($category);
        $part->setDescription(sprintf(
            'Impedance-matched Solid State Marx Generator - %s; %s substrate, %s mm.',
            $scan->moduleName,
            $scan->materialName,
            $scan->thicknessMm
        ));

        $part->addParameter($this->textParameter('Module', $scan->moduleName));
        $part->addParameter($this->textParameter('Substrate material', $scan->materialName));
        $part->addParameter($this->numericParameter('Substrate thickness', $scan->thicknessMm, 'mm'));

        $this->em->persist($part);

        return $part;
    }

    private function textParameter(string $name, string $value): PartParameter
    {
        $param = new PartParameter();
        $param->setName($name);
        $param->setGroup(self::PARAMETER_GROUP);
        $param->setValueText($value);

        return $param;
    }

    private function numericParameter(string $name, float $value, string $unit): PartParameter
    {
        $param = new PartParameter();
        $param->setName($name);
        $param->setGroup(self::PARAMETER_GROUP);
        $param->setValueTypical($value);
        $param->setUnit($unit);

        return $param;
    }
}
