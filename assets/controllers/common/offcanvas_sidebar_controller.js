/*
 * This file is part of Part-DB (https://github.com/Part-DB/Part-DB-symfony).
 *
 *  Copyright (C) 2019 - 2024 Jan Böhmer (https://github.com/jbtronics)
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

import {Controller} from "@hotwired/stimulus";
import {Offcanvas, Collapse} from "bootstrap";

const NAVBAR_MENU_ID = 'navbarContent';

/**
 * Attached to the responsive sidebar offcanvas (#sidebar-container, .offcanvas-md).
 *
 * On mobile the sidebar is a slide-in drawer. This controller:
 *  - dismisses the drawer when the user taps a link inside it or navigates (Turbo),
 *    so the drawer and its backdrop don't linger; and
 *  - keeps the drawer and the navbar menu (#navbarContent collapse) mutually
 *    exclusive, so only one of the two menus can be open at a time.
 */
export default class extends Controller {
    connect() {
        this._hide = this.hide.bind(this);

        //Close the drawer when a link inside the sidebar is clicked
        this._onClick = this._onClick.bind(this);
        this.element.addEventListener('click', this._onClick);

        //Close the drawer on any Turbo navigation
        document.addEventListener('turbo:visit', this._hide);

        //--- Mutual exclusivity with the navbar menu ---

        //When the drawer opens, collapse the navbar menu if it is open.
        this._onOffcanvasShow = () => {
            const navbar = document.getElementById(NAVBAR_MENU_ID);
            if (navbar && navbar.classList.contains('show')) {
                Collapse.getOrCreateInstance(navbar).hide();
            }
        };
        this.element.addEventListener('show.bs.offcanvas', this._onOffcanvasShow);

        //When the navbar menu opens, close the drawer. Delegated on document because
        //the navbar lives in a Turbo frame and may be re-rendered on navigation.
        this._onCollapseShow = (event) => {
            if (event.target && event.target.id === NAVBAR_MENU_ID) {
                this.hide();
            }
        };
        document.addEventListener('show.bs.collapse', this._onCollapseShow);
    }

    disconnect() {
        this.element.removeEventListener('click', this._onClick);
        this.element.removeEventListener('show.bs.offcanvas', this._onOffcanvasShow);
        document.removeEventListener('turbo:visit', this._hide);
        document.removeEventListener('show.bs.collapse', this._onCollapseShow);
    }

    _onClick(event) {
        if (event.target.closest('a')) {
            this.hide();
        }
    }

    hide() {
        //getInstance returns null if no offcanvas is currently shown (e.g. on desktop),
        //so we avoid instantiating one needlessly.
        Offcanvas.getInstance(this.element)?.hide();
    }
}
