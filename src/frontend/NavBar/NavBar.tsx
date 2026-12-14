import React from 'react';
import {
    Button,
    HStack,
    Box
} from '@chakra-ui/react'
import TitleBar from './components/TitleBar.tsx';
import { centerMap, getMap } from 'src/frontend/Pages/Map/Map';
import SideBar from './components/Sidebar.tsx';
import { YELLOW_BUTTON } from './buttonStyle.ts';

/**
 * Navbar Component
 */
export default function NavBar({ setPage, isMobile }) {
    return (
        <div id="title-bar">
            <HStack paddingX={4} paddingY={3} gap={4} width="100%" flexWrap="nowrap" className="items-center justify-content">
                <SideBar setPage={setPage} isMobile={isMobile} />

                <Box>
                    <button type="button" aria-label="Back to the map, centered on campus" onClick={() => { setPage("map"); centerMap(getMap()); }}>
                        <TitleBar />
                    </button>
                </Box>
                <div className="flex-grow"/>

                {/* On phones the page links live in the route menu, so there is a single header menu */}
                {!isMobile && (
                    <div className="flex flex-row gap-2 max-lg:hidden ">

                        <Button {...YELLOW_BUTTON} onClick={() => setPage("schedules")}>
                            Schedules
                        </Button>
                        <Button {...YELLOW_BUTTON} onClick={() => setPage("alerts")}>
                            Bus Alerts
                        </Button>
                        <Button {...YELLOW_BUTTON} onClick={() => setPage("about")}>
                            About
                        </Button>

                    </div>
                )}
            </HStack>

        </div>
    );
};
