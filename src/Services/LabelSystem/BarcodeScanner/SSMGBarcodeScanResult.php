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

use InvalidArgumentException;

/**
 * A self-describing barcode for the user's own SSMG (Solid State Marx Generator) PCBs.
 *
 * Format (strict, 8 dash-separated tokens):
 *   IM-SSMG-{DAY}-{MON}-{MODULE}-{THICKNESS}-{MATERIAL}-{UNIT}
 *   e.g. IM-SSMG-27-MAR-MMS-1M50-FR4-0005
 *
 * Unlike most barcode types, this code carries all of the board's metadata, so it can
 * be decoded without a prior database entry. {@see \App\Services\LabelSystem\BarcodeScanner\SSMGBoardRegistrar}
 * uses the parsed fields to find or auto-create the matching design Part and unit lot.
 */
readonly class SSMGBarcodeScanResult implements BarcodeScanResultInterface
{
    /** Strict pattern: IM-SSMG-DAY-MON-MODULE-THICKNESS-MATERIAL-UNIT */
    private const PATTERN = '/^IM-SSMG-(\d{1,2})-([A-Z]{3})-([A-Z]+)-(\d+M\d+)-([A-Z0-9]+)-(\d{3,4})$/';

    private const MODULE_NAMES = [
        'MMS' => 'Marx Modular Stage (power stage card)',
        'CTL' => 'Central Transmission Line',
    ];

    private const MATERIAL_NAMES = [
        'FR4'   => 'FR4 (e.g. S1000H)',
        'ROGRS' => 'Rogers',
    ];

    public string $designName;
    public float $thicknessMm;
    public string $moduleName;
    public string $materialName;

    public function __construct(
        public string $fullCode,
        public string $day,
        public string $month,
        public string $module,
        public string $thicknessToken,
        public string $material,
        public string $unit,
    ) {
        $this->thicknessMm = (float) str_replace('M', '.', $this->thicknessToken);
        $this->moduleName = self::MODULE_NAMES[$this->module] ?? $this->module;
        $this->materialName = self::MATERIAL_NAMES[$this->material] ?? $this->material;
        //One design Part per module x material x thickness combination
        $this->designName = sprintf('SSMG-%s-%s-%s', $this->module, $this->material, $this->thicknessToken);
    }

    /**
     * Returns true if the given input strictly matches the SSMG barcode format.
     */
    public static function isSSMGBarcode(string $input): bool
    {
        return preg_match(self::PATTERN, trim($input)) === 1;
    }

    /**
     * Parses the given input into a SSMGBarcodeScanResult. Throws if it does not match.
     */
    public static function parse(string $input): self
    {
        $input = trim($input);
        if (preg_match(self::PATTERN, $input, $m) !== 1) {
            throw new InvalidArgumentException('Not a valid SSMG barcode: ' . $input);
        }

        return new self(
            fullCode: $input,
            day: $m[1],
            month: $m[2],
            module: $m[3],
            thicknessToken: $m[4],
            material: $m[5],
            unit: $m[6],
        );
    }

    public function getDecodedForInfoMode(): array
    {
        return [
            'Project' => 'SSMG - Solid State Marx Generator',
            'Module' => sprintf('%s (%s)', $this->moduleName, $this->module),
            'Material' => $this->materialName,
            'Substrate thickness' => $this->thicknessMm . ' mm',
            'Release date' => $this->day . ' ' . $this->month,
            'Unit' => $this->unit,
            'Full code' => $this->fullCode,
        ];
    }
}
